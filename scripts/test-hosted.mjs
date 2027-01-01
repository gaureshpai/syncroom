// Run after a production build in the isolated test checkout. No live Supabase.
import assert from "node:assert/strict";
import { fork } from "node:child_process";
import { createHash, randomUUID } from "node:crypto";
import { once } from "node:events";
import { readFileSync } from "node:fs";
import { createServer } from "node:http";
import { editorVersion } from "../lib/editor-version.ts";

const Y = process.send ? null : await import("yjs");

import {
  editor,
  liveSync,
  other,
  owner,
  rpcQuery,
  sql,
  withDatabase,
} from "./postgres-fixture.mjs";

const here = new URL(import.meta.url);
const cutoverTest = process.argv.includes("--cutover");
const loopback = "127.0.0.1";
async function listen(server) {
  server.listen(0, loopback);
  await once(server, "listening");
  return "http://" + loopback + ":" + server.address().port;
}

async function serveNext() {
  process.once("disconnect", () => process.exit(1));
  let handle;
  const server = createServer((req, res) => handle(req, res));
  const site = await listen(server);
  process.env.SYNCROOM_SITE_URL = process.env.TEST_CANONICAL_SITE || site;
  process.env.NEXT_PUBLIC_SITE_URL = process.env.SYNCROOM_SITE_URL;
  const next = (await import("next")).default;
  const app = next({
    dev: false,
    hostname: loopback,
    port: server.address().port,
  });
  await app.prepare();
  handle = app.getRequestHandler();
  process.send(site);
}

const key = "sb_secret_" + randomUUID();
const publishable = "sb_publishable_" + randomUUID();
const users = new Map([
  [owner, "owner"],
  [editor, "editor"],
  [other, "other"],
]);
const tokens = new Map(Array.from(users.keys(), (id) => [id, randomUUID()]));
const workers = new Set();

async function start(api, overrides = {}) {
  const worker = fork(here, ["serve"], {
    windowsHide: true,
    env: {
      ...process.env,
      NODE_ENV: "production",
      NEXT_TELEMETRY_DISABLED: "1",
      SYNCROOM_BACKEND: "supabase",
      SYNCROOM_INVITE_EMAIL: "",
      SYNCROOM_RESEND_API_KEY: "",
      SYNCROOM_RESEND_FROM: "",
      SUPABASE_URL: api,
      SUPABASE_PUBLISHABLE_KEY: publishable,
      SYNCROOM_SUPABASE_SECRET_KEY: key,

      SYNCROOM_SITE_MODE: "editor",
      SYNCROOM_CUTOVER: "confirmed",
      NEXT_PUBLIC_SUPABASE_URL: api,
      NEXT_PUBLIC_SUPABASE_PUBLISHABLE_KEY: publishable,
      SUPABASE_SERVICE_ROLE_KEY: "",
      RESEND_API_KEY: "",
      TEST_CANONICAL_SITE: "",
      ...overrides,
    },
  });
  workers.add(worker);
  worker.once("exit", () => workers.delete(worker));
  const site = await new Promise((resolve, reject) => {
    const timer = setTimeout(
      () => reject(Error("Next startup timed out")),
      45000,
    );
    worker.once("message", (site) => {
      clearTimeout(timer);
      resolve(site);
    });
    worker.once("exit", (code) => {
      clearTimeout(timer);
      reject(Error("Next exited: " + code));
    });
    worker.once("error", reject);
  });
  async function request(actor, action, fields = {}, status = 200) {
    const response = await fetch(site + "/api/local", {
      method: "POST",
      redirect: "error",
      signal: AbortSignal.timeout(30000),
      headers: {
        "content-type": "application/json",
        origin: site,
        cookie: "syncroom-access=" + tokens.get(actor),
      },
      body: JSON.stringify({ action, editorVersion, ...fields }),
    });
    const body = await response.json();
    assert.equal(response.status, status, action);
    return body;
  }
  async function health(expected) {
    const res = await fetch(site + "/api/health", {
      redirect: "error",
      signal: AbortSignal.timeout(30000),
    });
    assert.equal(res.status, expected);
    const body = await res.json();
    assert.equal(body.status, expected === 200 ? "ok" : "unavailable");
    if (expected === 200) assert.equal(body.persistence, "supabase");
  }
  async function files(actor, query, data, status = 200) {
    const res = await fetch(site + "/api/files?" + new URLSearchParams(query), {
      method: data ? "POST" : "GET",
      body: data,
      redirect: "error",
      signal: AbortSignal.timeout(30000),
      headers: { origin: site, cookie: "syncroom-access=" + tokens.get(actor) },
    });
    assert.equal(res.status, status, "files");
    return res;
  }
  return { worker, request, files, health, site };
}

async function stop(worker) {
  if (!workers.has(worker)) return;
  const closed = once(worker, "exit");
  worker.kill("SIGKILL");
  await closed;
}

function gateway() {
  const pending = new Set();
  let release;
  const gate = new Promise((resolve) => {
    release = resolve;
  });
  const objects = new Map();
  const stats = {
    objects,
    gatewayErrors: [],
    password: randomUUID(),
    publicBucket: false,
    unverified: null,
    storageCalls: 0,
    polls: 0,
    conflicts: 0,
    commits: 0,
    crash: null,
    crashed: false,
  };
  const server = createServer(async (req, res) => {
    let stage = "routing";
    function reply(status, body) {
      res.writeHead(status, { "content-type": "application/json" });
      res.end(JSON.stringify(body));
    }
    try {
      const path = new URL(req.url, "http://127.0.0.1").pathname;
      stage = path.startsWith("/auth/")
        ? "auth"
        : path.startsWith("/storage/")
          ? "storage"
          : "rpc";
      if (path === "/auth/v1/recover") {
        assert.equal(req.method, "POST");
        const parts = [];
        for await (const part of req) parts.push(part);
        const input = JSON.parse(Buffer.concat(parts));
        assert.equal(input.email, "owner@example.org");
        assert.equal(input.code_challenge_method, "s256");
        const dest = new URL(req.url, "http://127.0.0.1").searchParams.get(
          "redirect_to",
        );
        assert.equal(dest, stats.callback);
        stats.challenge = input.code_challenge;
        return reply(200, {});
      }
      if (path === "/auth/v1/token") {
        const parts = [];
        for await (const part of req) parts.push(part);
        const input = JSON.parse(Buffer.concat(parts));
        if (
          cutoverTest &&
          new URL(req.url, "http://127.0.0.1").searchParams.get(
            "grant_type",
          ) === "password"
        ) {
          assert.equal(req.method, "POST");
          assert.ok(req.headers.apikey === publishable);
          if (
            input.email !== "editor@example.org" ||
            input.password !== stats.password
          )
            return reply(400, { error_code: "invalid_credentials" });
          stats.signedIn = editor;
          return reply(200, {
            access_token: tokens.get(editor),
            refresh_token: randomUUID(),
            expires_in: 3600,
            user: {
              id: editor,
              email: input.email,
              email_confirmed_at: "2026-01-02T00:00:00Z",
            },
          });
        }
        assert.equal(input.auth_code, "reset-fixture");
        assert.equal(
          createHash("sha256").update(input.code_verifier).digest("base64url"),
          stats.challenge,
        );
        stats.challenge = null;
        stats.resetToken = randomUUID();
        return reply(200, {
          access_token: stats.resetToken,
          expires_in: 3600,
          user: {
            id: owner,
            email: "owner@example.org",
            email_confirmed_at: "2026-01-01T00:00:00Z",
          },
        });
      }
      if (path === "/auth/v1/user" && req.method === "PUT") {
        assert.ok(
          stats.resetToken &&
            req.headers.authorization === "Bearer " + stats.resetToken,
        );
        const parts = [];
        for await (const part of req) parts.push(part);
        assert.equal(
          typeof JSON.parse(Buffer.concat(parts)).password,
          "string",
        );
        stats.recovered = true;
        return reply(200, { id: owner });
      }
      if (path === "/auth/v1/logout") {
        if (req.headers.authorization === "Bearer " + tokens.get(other))
          return reply(503, {});
        assert.equal(req.headers.authorization, "Bearer " + stats.resetToken);
        stats.resetToken = null;
        return reply(200, {});
      }
      if (path === "/auth/v1/user") {
        assert.ok(
          req.headers.apikey === publishable,
          "Expected publishable key",
        );
        const id = Array.from(tokens.keys()).find(
          (id) => req.headers.authorization === "Bearer " + tokens.get(id),
        );
        if (!id) return reply(401, {});
        return reply(200, {
          id,
          email: users.get(id) + "@example.org",
          email_confirmed_at:
            id === stats.unverified ? null : "2026-01-02T00:00:00Z",
        });
      }
      assert.ok(req.headers.apikey === key, "Expected server key");
      if (path === "/storage/v1/bucket/syncroom-v2-files")
        return reply(200, {
          id: "syncroom-v2-files",
          public: stats.publicBucket,
        });
      const chunks = [];
      for await (const chunk of req) chunks.push(chunk);
      const root = "/storage/v1/object/";
      if (path.startsWith(root)) {
        stats.storageCalls++;
        const bucket = "syncroom-v2-files/";
        if (path === root + "list/syncroom-v2-files" && req.method === "POST") {
          const { prefix, offset, limit } = JSON.parse(Buffer.concat(chunks));
          assert.ok(Number.isInteger(offset) && offset >= 0);
          assert.equal(limit, 101);
          assert.match(prefix, /^[a-f0-9]{12}\/$/);
          const names = Array.from(objects.keys())
            .filter((k) => k.startsWith(prefix))
            .map((k) => ({ name: k.slice(prefix.length) }));
          return reply(200, names.reverse().slice(offset, offset + limit));
        }
        if (req.method === "POST" && path.startsWith(root + bucket)) {
          const name = path.slice((root + bucket).length);
          assert.equal(req.headers["x-upsert"], "false");
          assert.match(name, /^[a-f0-9]{12}\/[a-f0-9-]{36}-[\w.-]+$/);
          if (objects.has(name)) return reply(409, {});
          objects.set(name, Buffer.concat(chunks));
          return reply(200, { Key: bucket + name });
        }
        const download = root + "authenticated/" + bucket;
        if (req.method === "GET" && path.startsWith(download)) {
          const file = objects.get(path.slice(download.length));
          if (!file) return reply(404, {});
          res.writeHead(200, { "content-type": "application/octet-stream" });
          return res.end(file);
        }
        return reply(404, {});
      }
      const name = path.slice("/rest/v1/rpc/".length);
      assert.ok(
        path.startsWith("/rest/v1/rpc/") &&
          ["syncroom_v2", "syncroom_v2_poll"].includes(name),
      );
      assert.equal(req.method, "POST");
      const { p_actor: actor, p_input: input } = JSON.parse(
        Buffer.concat(chunks),
      );
      // Block the first commit until both processes have read the initial state.
      if (input.action === "commit" && stats.slow) {
        stats.slow = false;
        await new Promise((resolve) => setTimeout(resolve, 12500));
      }
      if (input.action === "commit" && input.version === 0) {
        pending.add(actor);
        if (pending.size === 2) release();
        await gate;
      }
      // Pause an actual Next request after sync has authorized its initial read.
      // PostgreSQL still decides the result under the room lock.
      const probe =
        input.action === "commit" && actor === editor ? stats.probe : undefined;
      if (probe) {
        probe.events.entered = performance.now();
        if (!probe.acceptFirst) await probe.pause();
        probe.events.sqlStarted = performance.now();
      }
      stage = "postgres";
      let result;
      try {
        result = JSON.parse(
          await sql(
            "set role service_role;select " +
              rpcQuery(actor, input, name) +
              ";",
          ),
        );
      } catch (error) {
        // PostgREST answers 404 until the optional live-sync-v2.sql is installed.
        if (
          name === "syncroom_v2_poll" &&
          /function public\.syncroom_v2_poll\(.*does not exist/.test(
            error.message,
          )
        )
          return reply(404, { code: "PGRST202" });
        throw error;
      }
      if (name === "syncroom_v2_poll") stats.polls++;
      if (probe) {
        probe.events.sqlFinished = performance.now();
        probe.events.sqlStatus = result.status ?? 200;
        if (probe.acceptFirst) await probe.pause();
      }
      if (result.status === 409) stats.conflicts++;
      if (input.action === "commit" && !result.error) {
        stats.commits++;
        if (stats.crash) {
          const worker = stats.crash;
          stats.crash = null;
          stats.crashed = true;
          await stop(worker);
          return res.destroy();
        }
      }
      reply(200, result);
    } catch (error) {
      // Suppress request bodies, SQL and credentials in diagnostic output.
      const failure = {
        stage,
        code:
          typeof error?.code === "string" && /^[A-Z_]+$/.test(error.code)
            ? error.code
            : "REQUEST_ERROR",
        aborted: req.aborted,
      };
      stats.gatewayErrors.push(failure);
      console.error("Local gateway request failed", failure);
      reply(500, { error: "Fixture failure" });
    }
  });
  return { server, stats, release };
}

const encode = (data) => Buffer.from(data).toString("base64");
function merge(doc, response) {
  Y.applyUpdate(doc, Buffer.from(response.update, "base64"));
  return doc;
}
function batch(doc, value) {
  const before = Y.encodeStateVector(doc);
  const run = new Y.XmlText();
  doc.getXmlFragment("content").get(0).insert(0, [run]);
  run.insert(0, value);
  return {
    update: encode(Y.encodeStateAsUpdate(doc, before)),
    vector: encode(Y.encodeStateVector(doc)),
  };
}
async function verifyFiles(first, second, stats, roomId) {
  const invitation = await first.request(owner, "invite", {
    roomId,
    email: "other@example.org",
    role: "viewer",
  });
  const accepted = await second.request(other, "join", {
    token: invitation.token,
  });
  assert.equal(accepted.room.role, "viewer");
  const payload = Buffer.from([0, 255, 65, 0, 128, 10, 11]);
  const query = { roomId, name: "notes 1.bin" };
  const uploaded = await second.files(editor, query, payload);
  const { key: fileKey } = await uploaded.json();
  assert.match(fileKey, /^[a-f0-9-]{36}-notes_1\.bin$/);
  const listing = await first.files(other, { roomId });
  assert.deepEqual((await listing.json()).keys, [fileKey]);
  for (let i = 0; i < 100; i++)
    stats.objects.set(roomId + "/" + randomUUID() + "-file.txt", payload);
  const firstPage = await (await first.files(other, { roomId })).json();
  assert.equal(firstPage.keys.length, 100);
  assert.equal(firstPage.nextOffset, 100);
  const older = { roomId, offset: firstPage.nextOffset };
  assert.deepEqual(await (await second.files(other, older)).json(), {
    uploadLimit: 5 * 1024 * 1024,
    keys: [fileKey],
    nextOffset: null,
  });
  for (const offset of ["-1", "1.5", "1e9", "1000000000"])
    await first.files(other, { roomId, offset }, undefined, 400);
  const download = { roomId, key: fileKey };
  const file = await first.files(other, download);
  assert.equal(
    file.headers.get("content-disposition"),
    'attachment; filename="notes_1.bin"',
  );
  assert.equal(file.headers.get("x-content-type-options"), "nosniff");
  assert.match(file.headers.get("cache-control"), /no-store/);
  assert.deepEqual(Buffer.from(await file.arrayBuffer()), payload);
  const calls = stats.storageCalls;
  await first.files(other, query, payload, 403);
  await first.request(owner, "access", {
    roomId,
    userId: other,
    role: "remove",
  });
  await second.files(other, { roomId }, undefined, 403);
  await second.files(other, older, undefined, 403);
  await second.files(other, download, undefined, 403);
  await second.files(other, query, payload, 403);
  stats.unverified = editor;
  await second.files(editor, download, undefined, 401);
  stats.unverified = null;
  stats.publicBucket = true;
  await second.health(503);
  await first.files(owner, query, payload, 503);
  await second.files(editor, download, undefined, 503);
  await first.files(owner, { roomId }, undefined, 503);
  assert.equal(
    stats.storageCalls,
    calls,
    "Denied requests must not reach object storage",
  );
  stats.publicBucket = false;
  await first.health(200);
  console.log(
    "PASS file bytes, viewer reads, revoked access and public-bucket rejection",
  );
}

/** Use the deployed site's root route and real session cookies, without a pre-seeded browser. */
async function verifyRootSite(api, stats) {
  const { seedLegacy } = await import("./test-migration.mjs");
  const { plan } = await import("./legacy-migration.mjs");
  const { rows, query, source } = await seedLegacy(true);
  const { site, request, health, files } = await start(api);
  await health(503);
  await request(owner, "list", {}, 503);
  await sql(plan(rows, true, { commit: true }));
  await health(200);
  await sql("alter table public.yjs_updates disable trigger syncroom_cutover");
  await health(503);
  await request(owner, "list", {}, 503);
  await sql("alter table public.yjs_updates enable trigger syncroom_cutover");
  await health(200);
  const [room] = (await request(owner, "list")).rooms;
  assert.equal(room.title, "Revised 🌱");
  const stale = { roomId: room.id, expectedActorId: editor };
  await request(owner, "room", stale, 409);
  await request(
    owner,
    "access",
    { ...stale, userId: editor, role: "viewer" },
    409,
  );
  await request(owner, "emailInvite", stale, 409);
  await files(owner, stale, undefined, 409);
  await files(owner, stale, Buffer.from("wrong account"), 409);
  const { chromium } = await import("playwright");
  const browser = await chromium.launch({
    executablePath: process.env.SYNCROOM_TEST_CHROMIUM || undefined,
  });
  try {
    const context = await browser.newContext();
    const page = await context.newPage();
    page.setDefaultTimeout(40000);
    const post = (path, data) =>
      page.request.post(site + path, { headers: { origin: site }, data });
    const local = (action) => post("/api/local", { action });
    assert.equal((await local("list")).status(), 401);
    await page.goto(site);
    await page.getByLabel("Email", { exact: true }).fill("editor@example.org");
    await page.locator("[name=password]").fill(stats.password);
    await page.getByRole("button", { name: "Sign in", exact: true }).click();
    await page.getByRole("link", { name: /Revised 🌱/ }).click();
    assert.equal(stats.signedIn, editor);
    assert.equal((await (await local("session")).json()).user.id, editor);
    const body = page.getByLabel("Document body");
    await body.filter({ hasText: "Start Hello 🌎" }).waitFor();
    assert.equal(new URL(page.url()).pathname, "/");
    assert.equal(new URL(page.url()).searchParams.get("room"), room.id);
    assert.equal(
      await page.getByLabel("Document title").inputValue(),
      room.title,
    );
    for (const path of [
      "/api/rooms/" + room.id + "/updates",
      "/api/invites/email",
    ]) {
      assert.equal((await post(path, {})).status(), 410, path);
    }
    await body.click();
    await page.keyboard.press("Control+End");
    const marker = "Root site edit";
    await page.keyboard.insertText(marker);
    await body.filter({ hasText: marker }).waitFor();
    await page.getByRole("status").filter({ hasText: "Saved" }).waitFor();
    await page.reload();
    await body.filter({ hasText: marker }).waitFor();
    const sync = { roomId: room.id, userId: owner, clientId: "root-check" };
    const doc = merge(new Y.Doc(), await request(owner, "sync", sync));
    assert.ok(doc.getXmlFragment("content").toString().includes(marker));
    await request(other, "room", { roomId: room.id }, 403);
    assert.equal(await sql(query), source);
    await sql(
      "alter table public.yjs_updates disable trigger syncroom_cutover",
    );
    try {
      await page.close();
      await context.addCookies([
        {
          name: "syncroom-access",
          value: tokens.get(other),
          url: site,
          httpOnly: true,
        },
      ]);
      const unavailable = await context.newPage();
      await unavailable.goto(site);
      await unavailable
        .getByRole("button", { name: "Sign out of this browser" })
        .click();
      await unavailable
        .getByText(/Remote revocation was not confirmed/)
        .waitFor();
      const remaining = await context.cookies(site);
      assert.ok(
        !remaining.some(({ name }) =>
          ["syncroom-access", "syncroom-refresh"].includes(name),
        ),
      );
      await unavailable.close();
    } finally {
      await sql(
        "alter table public.yjs_updates enable trigger syncroom_cutover",
      );
    }
    console.log(
      "PASS stale actor guards and local logout while SQL fence is unavailable",
    );
    console.log(
      "PASS root / password sign-in with fixture Auth, migrated editor UUID, edit, reload, owner readback, nonmember denial, legacy HTTP fence and original source preservation",
    );
  } finally {
    await browser.close();
  }
}

async function verify() {
  const { server, stats, release } = gateway();
  const api = await listen(server);
  try {
    if (cutoverTest) {
      // The two-writer barrier belongs to the separate CAS rehearsal.
      release();
      await verifyRootSite(api, stats);
      return;
    }
    const { seedLegacy } = await import("./test-migration.mjs");
    const { plan } = await import("./legacy-migration.mjs");
    const { rows, query, source } = await seedLegacy(true);
    if (process.argv.includes("--fresh")) {
      release();
      const app = await start(api);
      await app.health(503);
      await sql(
        readFileSync(new URL("../supabase/fresh-start.sql", here), "utf8"),
      );
      await app.health(200);
      assert.deepEqual((await app.request(owner, "list")).rooms, []);
      await browserFlow(app.site, stats);
      assert.equal(await sql(query), source);
      await sql("alter table public.rooms disable trigger syncroom_cutover");
      await app.health(503);
      console.log("PASS fresh hosted launch and disabled fence rejection");
      return;
    }
    await sql(plan(rows, true, { commit: true }));
    const incomplete = await start(api, { SUPABASE_PUBLISHABLE_KEY: "" });
    await incomplete.health(503);
    await stop(incomplete.worker);
    const mismatched = await start(api, {
      TEST_CANONICAL_SITE: "http://127.0.0.1:1",
    });
    assert.match(
      (await mismatched.request(owner, "google", {}, 403)).error,
      /Open Syncroom at/,
    );
    await stop(mismatched.worker);
    const first = await start(api);
    const alias = await fetch(first.site + "/api/local", {
      method: "POST",
      headers: {
        "Content-Type": "application/json",
        Origin: "http://localhost:9999",
      },
      body: JSON.stringify({ action: "google" }),
    });
    assert.equal(alias.status, 403);
    assert.equal(alias.headers.has("set-cookie"), false);
    const second = await start(api);
    assert.notEqual(first.worker.pid, second.worker.pid);
    const a = first.request,
      b = second.request;
    await first.health(200);
    await a(owner, "commit", {}, 400);
    assert.equal((await a(owner, "session")).user.id, owner);
    // Exercise migrated identities and room state through both real Next processes.
    const [legacy] = (await a(owner, "list")).rooms;
    assert.equal(legacy.role, "owner");
    assert.equal(legacy.title, "Revised 🌱");
    const migrated = { roomId: legacy.id };
    assert.equal((await b(editor, "room", migrated)).room.role, "editor");
    await a(other, "room", migrated, 403);
    const migratedSync = { ...migrated, userId: editor, clientId: "migrated" };
    const before = merge(new Y.Doc(), await b(editor, "sync", migratedSync));
    assert.match(before.getXmlFragment("content").toString(), /Start Hello 🌎/);
    assert.equal(await sql(query), source);
    const { room } = await a(owner, "create", { title: "Hosted test" });
    const roomId = room.id;
    const { token } = await a(owner, "invite", {
      roomId,
      email: "editor@example.org",
      role: "editor",
    });
    await a(owner, "claimMail", { roomId, token }, 400);
    await a(owner, "emailInvite", { roomId, token }, 503);
    stats.unverified = editor;
    assert.ok((await b(editor, "session")).user === null);
    await b(editor, "join", { token }, 401);
    stats.unverified = null;
    await b(other, "join", { token, email: "editor@example.org" }, 403);
    assert.equal((await b(editor, "join", { token })).room.role, "editor");
    // Lost redemption response, retry through a different Next instance.
    assert.equal((await a(editor, "join", { token })).room.role, "editor");
    await b(other, "join", { token }, 403);
    await verifyFiles(first, second, stats, roomId);
    const A = { roomId, userId: owner, clientId: "alpha" },
      B = { roomId, userId: editor, clientId: "beta" };
    await b(editor, "sync", A, 401);
    const local = merge(new Y.Doc(), await a(owner, "sync", A));
    const remote = merge(new Y.Doc(), await b(editor, "sync", B));
    const [one, two] = await Promise.all([
      a(owner, "sync", { ...A, ...batch(local, "A") }),
      b(editor, "sync", { ...B, ...batch(remote, "B") }),
    ]);
    merge(local, one);
    merge(remote, two);
    merge(local, await b(owner, "sync", A));
    merge(remote, await a(editor, "sync", B));
    assert.deepEqual(
      Y.encodeStateAsUpdate(local),
      Y.encodeStateAsUpdate(remote),
    );
    assert.match(
      local.getXmlFragment("content").toString(),
      /^<paragraph>(AB|BA)<\/paragraph>$/,
    );
    assert.equal(stats.conflicts, 1);
    assert.equal(stats.commits, 2);
    console.log(
      "PASS two Next processes, verified invites, forced CAS conflict and convergence",
    );

    // Terminate Next after PostgreSQL commits but before the HTTP acknowledgment.
    const upload = { ...A, ...batch(local, "C") };
    stats.crash = first.worker;
    await assert.rejects(
      a(owner, "sync", upload),
      /fetch failed|terminated|socket/i,
    );
    await stop(second.worker);
    assert.equal(stats.crashed, true);
    const restarted = await start(api);
    const fresh = merge(
      new Y.Doc(),
      await restarted.request(editor, "sync", B),
    );
    assert.deepEqual(
      Y.encodeStateAsUpdate(fresh),
      Y.encodeStateAsUpdate(local),
    );
    await restarted.request(owner, "sync", upload);
    const replayed = merge(
      new Y.Doc(),
      await restarted.request(editor, "sync", B),
    );
    assert.deepEqual(
      Y.encodeStateAsUpdate(replayed),
      Y.encodeStateAsUpdate(local),
    );
    assert.equal(
      await sql(
        `select count(*) from syncroom_v2_private.updates where room_id='${roomId}';`,
      ),
      "4",
    );
    console.log(
      "PASS post-commit crash, fresh process recovery and idempotent retry",
    );
    await restarted.request(editor, "sync", {
      ...migratedSync,
      ...batch(before, "Recovered "),
    });
    const after = merge(
      new Y.Doc(),
      await restarted.request(owner, "sync", {
        ...migrated,
        userId: owner,
        clientId: "verify",
      }),
    );
    assert.match(
      after.getXmlFragment("content").toString(),
      /Recovered Start Hello 🌎/,
    );
    assert.equal(await sql(query), source);
    console.log(
      "PASS legacy owner, editor, nonmember, title, converted content and new write through hosted routes",
    );
    await verifyInFlight(restarted.request, stats, roomId, A, B);
    assert.equal(stats.polls, 0);
    // Install the optional SQL twice on this used database, then repeat the
    // access races and the whole browser flow through it. A fresh server skips
    // the minute that a running one waits before looking again.
    await sql(liveSync + liveSync);
    await stop(restarted.worker);
    const upgraded = await start(api);
    await verifyInFlight(upgraded.request, stats, roomId, A, B);
    assert.ok(stats.polls > 0);
    console.log("PASS optional live sync SQL on an existing hosted database");
    await browserFlow(upgraded.site, stats);
  } finally {
    release();
    await Promise.all([...workers].map(stop));
    server.closeAllConnections();
    server.close();
    assert.deepEqual(stats.gatewayErrors, [], "Unexpected gateway errors");
  }
}

if (process.argv[2] === "serve" && process.send) await serveNext();
else await withDatabase(verify);
/** Bound both orders by completed SQL calls, independently of browser delivery. */
async function verifyInFlight(request, stats, roomId, A, B) {
  for (const acceptFirst of [true, false]) {
    const read = async () =>
      merge(new Y.Doc(), await request(owner, "sync", A));
    const count = () =>
      sql(
        `select count(*) from syncroom_v2_private.updates where room_id='${roomId}';`,
      );
    const beforeCount = Number(await count());
    const doc = await read();
    const prior = doc.getXmlFragment("content").toString();
    const update = batch(doc, acceptFirst ? "accepted" : "rejected");
    const held = Promise.withResolvers(),
      resume = Promise.withResolvers();
    const events = {};
    stats.probe = {
      acceptFirst,
      events,
      pause: () => {
        held.resolve();
        return resume.promise;
      },
    };
    const write = request(
      editor,
      "sync",
      { ...B, ...update },
      acceptFirst ? 200 : 403,
    );
    try {
      await Promise.race([
        held.promise,
        write.then(() => {
          throw Error("Commit barrier bypassed");
        }),
      ]);
      events.accessStarted = performance.now();
      await request(owner, "access", {
        roomId,
        userId: editor,
        role: "viewer",
      });
      events.accessCommitted = performance.now();
    } finally {
      stats.probe = undefined;
      resume.resolve();
    }
    await write;
    console.log(
      "Hosted commit boundaries (monotonic ms)",
      JSON.stringify(events),
    );
    assert.ok(events.entered <= events.accessStarted);
    assert.equal(events.sqlStatus, acceptFirst ? 200 : 403);
    assert.ok(
      acceptFirst
        ? events.sqlFinished <= events.accessStarted
        : events.sqlStarted >= events.accessCommitted,
    );
    assert.equal(Number(await count()), beforeCount + Number(acceptFirst));
    const viewer = await request(editor, "sync", B);
    assert.equal(viewer.role, "viewer");
    const expected = acceptFirst
      ? doc.getXmlFragment("content").toString()
      : prior;
    assert.equal(
      merge(new Y.Doc(), viewer).getXmlFragment("content").toString(),
      expected,
    );
    assert.equal((await read()).getXmlFragment("content").toString(), expected);
    await request(owner, "access", { roomId, userId: editor, role: "editor" });
  }
}

async function browserFlow(site, stats) {
  const { chromium } = await import("playwright");
  const browser = await chromium.launch({
    executablePath: process.env.SYNCROOM_TEST_CHROMIUM,
  });
  const errors = [];
  try {
    const page = async (id) => {
      const ctx = await browser.newContext();
      if (id)
        await ctx.addCookies([
          {
            name: "syncroom-access",
            value: tokens.get(id),
            url: site,
            httpOnly: true,
          },
        ]);
      const p = await ctx.newPage();
      p.setDefaultTimeout(40000);
      p.on("response", (r) => {
        if (r.status() >= 500)
          errors.push("HTTP " + r.status() + " " + new URL(r.url()).pathname);
      });
      p.on("pageerror", (e) => errors.push(e.name));
      return p;
    };
    const a = await page(owner),
      b = await page(editor),
      anonymous = await page();
    await anonymous.goto(site);
    await anonymous.getByText("Continue with Google").waitFor();
    stats.callback = site + "/api/auth/callback";
    await anonymous.getByRole("button", { name: "Forgot password?" }).click();
    await anonymous
      .getByLabel("Email", { exact: true })
      .fill("owner@example.org");
    await anonymous.getByRole("button", { name: "Send reset link" }).click();
    await anonymous
      .getByRole("heading", { name: "Check your email" })
      .waitFor();
    assert.ok(stats.challenge);
    await anonymous.goto(stats.callback + "?code=reset-fixture");
    await anonymous
      .getByRole("heading", { name: "Choose a new password" })
      .waitFor();
    const staleLogout = await anonymous.request.post(site + "/api/local", {
      headers: { origin: site },
      data: { action: "logout", expectedActorId: editor },
    });
    assert.equal(staleLogout.status(), 409);
    assert.equal(staleLogout.headers()["set-cookie"], undefined);
    const denied = await anonymous.request.post(site + "/api/local", {
      headers: { origin: site },
      data: { action: "list" },
    });
    assert.equal(denied.status(), 401);
    const nextPassword = randomUUID();
    await anonymous.locator("[name=password]").fill(nextPassword);
    await anonymous.locator("[name=confirm]").fill(nextPassword);
    await anonymous.getByRole("button", { name: "Update password" }).click();
    await anonymous.getByText(/Password updated/).waitFor();
    assert.equal(stats.recovered, true);
    assert.equal(stats.resetToken, null);
    console.log(
      "PASS browser PKCE recovery, no room access, password update and recovery logout with fixture Auth",
    );
    const signingOut = await page(other);
    await signingOut.goto(site);
    await signingOut
      .getByRole("button", { name: "Account", exact: true })
      .click();
    await signingOut
      .getByRole("button", { name: "Sign out", exact: true })
      .click();
    await signingOut.getByText(/Signed out in this browser/).waitFor();
    await signingOut.getByText("Continue with Google").waitFor();
    assert.equal(
      await signingOut
        .getByRole("button", { name: "Account", exact: true })
        .count(),
      0,
    );
    await signingOut.close();

    // A second same-origin tab changes the shared cookie after the dashboard loads.
    const stale = await page(owner);
    await stale.goto(site);
    await stale.getByRole("button", { name: /New document/ }).click();
    const secondTab = await stale.context().newPage();
    await secondTab.context().addCookies([
      {
        name: "syncroom-access",
        value: tokens.get(editor),
        url: site,
        httpOnly: true,
      },
    ]);
    const mismatched = await stale.request.post(site + "/api/local", {
      headers: { origin: site },
      data: { action: "logout", expectedActorId: owner },
    });
    assert.equal(mismatched.status(), 409);
    assert.equal(mismatched.headers()["set-cookie"], undefined);
    await stale.locator("[name=title]").fill("Wrong account");
    await stale
      .getByRole("button", { name: "Create document", exact: true })
      .click();
    await stale.getByText("Account changed. Reopen Syncroom.").waitFor();
    await stale.context().close();
    console.log(
      "PASS stale dashboard rejects creation and logout after shared cookie switch",
    );
    await a.goto(site);
    const click = (p, name) =>
      p.getByRole("button", { name, exact: typeof name === "string" }).click();
    await click(a, /New document/);
    await a.locator("[name=title]").fill("Hosted browser");
    await click(a, "Create document");
    const body = (p) => p.getByLabel("Document body");
    await body(a).waitFor();
    const fileRoom = new URL(a.url()).searchParams.get("room");
    for (let i = 0; i < 101; i++)
      stats.objects.set(
        fileRoom + "/" + randomUUID() + "-attachment-" + i + ".txt",
        Buffer.from("synthetic"),
      );
    await click(a, "Details");
    await a.getByRole("button", { name: "Load more files" }).waitFor();
    const oldest = a.getByRole("link", {
      name: "attachment-0.txt",
      exact: true,
    });
    assert.equal(await oldest.count(), 0);
    // Fail just the first page-two request, then allow a real same-offset retry.
    const offsets = [];
    const listing = (url) =>
      url.pathname === "/api/files" && url.searchParams.has("offset");
    await a.route(listing, async (route) => {
      offsets.push(new URL(route.request().url()).searchParams.get("offset"));
      if (offsets.length === 1) return route.abort("failed");
      return route.continue();
    });
    await click(a, "Load more files");
    await a.getByText("Unable to list files.", { exact: true }).waitFor();
    assert.equal(
      await a.getByRole("link", { name: /^attachment-/ }).count(),
      100,
    );
    await click(a, "Retry listing");
    await oldest.waitFor();
    await a.unroute(listing);
    assert.deepEqual(offsets, ["100", "100"]);
    assert.equal(await a.getByText("Unable to list files.").count(), 0);
    assert.equal(
      await a
        .getByRole("button", { name: /Retry listing|Load more files/ })
        .count(),
      0,
    );
    assert.equal(
      await a.getByRole("link", { name: /^attachment-/ }).count(),
      101,
    );
    await click(a, "Close");
    console.log(
      "PASS 101 files, same-offset retry preserved page one and recovered page two",
    );
    await click(a, "Share");
    await a.getByLabel("Invitation access").selectOption("editor");
    await a.getByLabel("Recipient email").fill("editor@example.org");
    await click(a, "Create invite link");
    const link = await a.getByLabel("Invitation link").inputValue();
    assert.equal(new URL(link).origin, site);
    await click(a, "Close");
    await b.goto(link);
    await body(b).click();
    await b.keyboard.press("Control+End");
    stats.slow = true;
    await b.keyboard.insertText("Hosted collaboration");
    await body(b).filter({ hasText: "Hosted collaboration" }).waitFor();
    await body(a).filter({ hasText: "Hosted collaboration" }).waitFor();
    await b.getByRole("status").filter({ hasText: "Saved" }).waitFor();
    assert.equal(stats.slow, false);
    const history = async (p) => {
      await p
        .locator("summary")
        .filter({ hasText: /^File$/ })
        .click();
      await click(p, "Version history");
    };
    await history(b);
    await b.getByLabel("Version name").fill("Hosted checkpoint");
    await click(b, "Save version");
    await b.getByRole("button", { name: "Hosted checkpoint" }).waitFor();
    await click(b, "Close");
    await history(a);
    await click(a, "Hosted checkpoint");
    await a.getByLabel("Text preview").waitFor();
    assert.equal(
      await a.getByLabel("Text preview").inputValue(),
      "Hosted collaboration",
    );
    await click(a, "Restore as private copy");
    const restored = a.getByRole("link", { name: "Open restored copy" });
    await restored.waitFor();
    const copyUrl = new URL(await restored.getAttribute("href"), site);
    assert.equal(copyUrl.origin, site);
    assert.notEqual(copyUrl.href, a.url());
    const copyPage = await a.context().newPage();
    await copyPage.goto(copyUrl.href);
    await body(copyPage).filter({ hasText: "Hosted collaboration" }).waitFor();
    await copyPage.close();
    console.log("PASS hosted named version, peer preview and private restore");
    await a.reload();
    await body(a).filter({ hasText: "Hosted collaboration" }).waitFor();
    console.log(
      "PASS hosted Chromium recipient sharing, slow commit and reload",
      browser.version(),
    );
    assert.deepEqual(errors, []);
  } finally {
    await browser.close();
  }
}
