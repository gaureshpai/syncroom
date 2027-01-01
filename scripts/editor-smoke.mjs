import assert from "node:assert/strict";
import { randomBytes, randomUUID } from "node:crypto";
import {
  mkdirSync,
  mkdtempSync,
  readFileSync,
  rmSync,
  writeFileSync,
} from "node:fs";
import { createRequire, stripTypeScriptTypes } from "node:module";
import { dirname } from "node:path";
import { DatabaseSync } from "node:sqlite";
import { after, test } from "node:test";
import { gunzipSync, gzipSync } from "node:zlib";
import * as Y from "yjs";
import { editorVersion } from "../lib/editor-version.ts";

// Use the actual route with in-memory requests. Each server load gets fresh
// modules and a new SQLite connection, but all loads share one disposable file.
delete process.env.VERCEL;
delete process.env.VERCEL_ENV;
delete process.env.VERCEL_TARGET_ENV;
delete process.env.VERCEL_REGION;
delete process.env.VERCEL_URL;
process.env.SYNCROOM_SITE_MODE = "editor";
delete process.env.SYNCROOM_CUTOVER;
process.env.SYNCROOM_BACKEND = "sqlite";
const originalDb = process.env.SYNCROOM_DB;
const dirs = [];
let db;
let POST;
after(() => {
  db?.close();
  if (originalDb === undefined) delete process.env.SYNCROOM_DB;
  else process.env.SYNCROOM_DB = originalDb;
  for (const dir of dirs) rmSync(dir, { recursive: true, force: true });
});

async function startServer() {
  db?.close();
  db = undefined;
  const dir = mkdtempSync("./.syncroom-test-");
  dirs.push(dir);
  process.env.SYNCROOM_DB = dirs[0] + "/test.sqlite";
  // Keep relative imports intact and substitute only Next's request-bound cookie store.
  writeFileSync(
    dir + "/headers.mjs",
    `export const cookies = async () => ({
    get:key => key==="__Host-syncroom-access"?{value:"test-session"}:undefined,
    set:()=>{}
  });`,
  );
  for (const path of [
    "lib/editor-version",
    "lib/site-mode",
    "lib/health",
    "lib/cutover",
    "lib/packed",
    "lib/pictures",
    "lib/server/auth",
    "lib/server/packed",
    "lib/server/pictures",
    "lib/server/comments",
    "lib/server/database",
    "lib/server/rooms",
    "lib/hosted/auth",
    "lib/hosted/backend",
    "lib/hosted/listen",
    "lib/hosted/mail",
    "lib/hosted/pictures",
    "app/api/local/route",
    "app/api/health/route",
    "app/api/files/route",
    "app/api/auth/callback/route",
  ]) {
    const source = readFileSync(path + ".ts", "utf8")
      .replace(/"(\.{1,2}\/[^"]+)"/g, '"$1.mjs"')
      .replace('"next/server"', '"next/server.js"')
      .replace('"next/headers"', '"../../headers.mjs"');
    const target = dir + "/" + path + ".mjs";
    mkdirSync(dirname(target), { recursive: true });
    writeFileSync(target, stripTypeScriptTypes(source, { mode: "transform" }));
  }
  POST = (await import("../" + dir + "/app/api/local/route.mjs")).POST;
  db = (await import("../" + dir + "/lib/server/database.mjs")).database();
}
await startServer();
const { NextRequest } = createRequire(import.meta.url)("next/server");
function raw(body, headers = {}) {
  return POST(
    new NextRequest("https://localhost/api/local", {
      method: "POST",
      headers: { "content-type": "application/json", ...headers },
      body,
    }),
  );
}

function client(cookie = "") {
  async function send(action, fields = {}, status = 200) {
    const response = await raw(
      JSON.stringify({ action, editorVersion, ...fields }),
      { cookie },
    );
    const body = await response.json();
    assert.equal(
      response.status,
      status,
      action + " " + JSON.stringify(body.error),
    );
    if (status >= 400) assert.equal(typeof body.error, "string");
    send.setCookie = response.headers.get("set-cookie");
    cookie = send.setCookie?.split(";")[0] ?? cookie;
    return body;
  }
  send.clone = () => client(cookie);
  send.cookie = () => cookie;
  return send;
}
const credentials = (name) => ({
  email: name + "@example.org",
  name,
  password: "test-only-123",
});
const signup = (send, name) => send("signup", credentials(name));
const encode = (data) => Buffer.from(data).toString("base64");
function apply(doc, { update }) {
  Y.applyUpdate(doc, Buffer.from(update, "base64"));
  return doc;
}
function edit(doc, value) {
  const vector = Y.encodeStateVector(doc);
  const text = new Y.XmlText();
  doc.getXmlFragment("content").get(0).insert(0, [text]);
  text.insert(0, value);
  return encode(Y.encodeStateAsUpdate(doc, vector));
}

test("access, concurrent Yjs writes, replay, presence, revocation and logout", async () => {
  const a = client(),
    b = client(),
    c = client();
  await a("list", {}, 401);
  const { user: alice } = await signup(a, "Alice");
  const { user: bob } = await signup(b, "Bob");
  const { user: eve } = await signup(c, "Eve");
  const {
    room: { id: roomId },
  } = await a("create", { title: "Draft", password: "secret" });
  const A = { roomId, userId: alice.id, clientId: "a" },
    B = { roomId, userId: bob.id, clientId: "b" },
    C = { roomId, userId: eve.id, clientId: "c" };
  await b("sync", B, 403);
  await b("join", { roomId, password: "wrong" }, 401);
  await b("join", { roomId, password: "secret" });
  await b("delete", { roomId }, 403);
  await b("sync", A, 401);
  const { token } = await a("invite", { roomId, role: "viewer" });
  const redundant = await a("invite", { roomId, role: "viewer" });
  await b("join", { token: redundant.token });
  await c("join", { token: redundant.token }, 403);
  await c("join", { token });
  await b("join", { token }, 403);
  const wrong = new Y.Doc();
  wrong.getText("unexpected").insert(0, "ignored");
  await a("sync", { ...A, update: encode(Y.encodeStateAsUpdate(wrong)) }, 400);
  const docs = [new Y.Doc(), new Y.Doc()];
  const seed = Buffer.from((await a("sync", A)).update, "base64");
  const updates = docs.map((doc, i) => {
    Y.applyUpdate(doc, seed);
    const text = new Y.XmlText();
    doc.getXmlFragment("content").get(0).insert(0, [text]);
    text.insert(0, i ? "B" : "A");
    return encode(Y.encodeStateAsUpdate(doc));
  });
  await c("sync", { ...C, update: updates[0] }, 403);
  await Promise.all([
    a("sync", { ...A, update: updates[0] }),
    b("sync", { ...B, update: updates[1] }),
  ]);
  await b("sync", { ...B, update: updates[1] });
  const result = await c("sync", C);
  assert.equal(result.peers.length, 2);
  for (const doc of docs)
    Y.applyUpdate(doc, Buffer.from(result.update, "base64"));
  assert.equal(
    docs[0].getXmlFragment("content").toString(),
    docs[1].getXmlFragment("content").toString(),
  );
  assert.match(
    docs[0].getXmlFragment("content").toString(),
    /^<paragraph>(AB|BA)<\/paragraph>$/,
  );
  const independent = new DatabaseSync(process.env.SYNCROOM_DB, {
    readOnly: true,
  });
  const disk = new Y.Doc();
  Y.applyUpdate(
    disk,
    independent.prepare("SELECT state FROM rooms WHERE id=?").get(roomId).state,
  );
  const history = independent
    .prepare("SELECT payload FROM updates WHERE roomId=? ORDER BY id")
    .all(roomId);
  assert.equal(history.length, 3);
  const replay = new Y.Doc();
  for (const row of history) Y.applyUpdate(replay, row.payload);
  assert.deepEqual(Y.encodeStateAsUpdate(replay), Y.encodeStateAsUpdate(disk));
  independent.close();
  assert.equal(
    disk.getXmlFragment("content").toString(),
    docs[0].getXmlFragment("content").toString(),
  );
  const oldLink = await a("invite", { roomId, role: "editor" });
  await a("access", { roomId, userId: bob.id, role: "remove" });
  await b("join", { token: oldLink.token }, 403);
  await b("sync", B, 403);
  await b("join", { roomId, password: "secret" }, 403);
  await a("logout");
  await a("login", { email: alice.email, password: "invalid-1234" }, 401);
  await a("login", { email: alice.email, password: "test-only-123" });
  await a("delete", { roomId });
  await c("sync", C, 403);
  await a("logout");
  await a("sync", A, 401);
});

test("a stale tab cannot act on a newly signed-in account", async () => {
  const browser = client();
  const { user: first } = await signup(browser, "FirstTab");
  const { user: next } = await signup(browser, "SecondTab");
  const stale = { expectedActorId: first.id };
  await browser("create", { ...stale, title: "Wrong owner" }, 409);
  await browser("list", stale, 409);
  await browser("logout", stale, 409);
  assert.equal((await browser("session")).user.id, next.id);
  assert.deepEqual(
    (await browser("list", { expectedActorId: next.id })).rooms,
    [],
  );
});

test("reject invalid requests before opening a session", async () => {
  for (const [body, headers, status] of [
    [undefined, {}, 400],
    ["{", {}, 400],
    ["null", {}, 400],
    ['{"action":12}', {}, 400],
    ['{"action":"session"}', { "content-type": "text/plain" }, 415],
    ['{"action":"session"}', { origin: "https://example.org" }, 403],
    ['{"action":"session"}', { origin: "null" }, 403],
    ['{"action":"session"}', { origin: "malformed" }, 403],
    ["x".repeat(12000001), {}, 413],
  ]) {
    const response = await raw(body, headers);
    assert.equal(response.status, status);
    assert.equal(typeof (await response.json()).error, "string");
    assert.equal(response.headers.get("set-cookie"), null);
  }
});

test("account validation, cookie rotation, independent sessions and expiry", async () => {
  const browser = client(),
    second = client();
  const account = credentials("CaseTest");
  for (const invalid of [
    { email: "a@" },
    { name: " ".repeat(5) },
    { password: "1234567" },
    { password: "x".repeat(257) },
  ]) {
    await browser("signup", { ...account, ...invalid }, 400);
  }
  assert.equal((await browser("session")).user, null);
  const { user } = await browser("signup", account);
  assert.deepEqual(Object.keys(user).sort(), ["email", "id", "name"]);
  assert.equal(user.email, account.email.toLowerCase());
  for (const flag of ["HttpOnly", "Secure", "SameSite=lax", "Path=/"])
    assert.ok(browser.setCookie.includes(flag), flag);
  await second("signup", { ...account, email: user.email }, 409);
  await second("login", { ...account, password: "incorrect" }, 401);
  assert.equal((await second("session")).user, null);
  assert.deepEqual((await second("login", account)).user, user);
  const stale = browser.clone();
  await browser("login", account);
  await stale("list", {}, 401);
  const copied = browser.clone();
  await browser("logout");
  await copied("list", {}, 401);
  assert.deepEqual((await second("session")).user, user);
  db.prepare("UPDATE sessions SET expires=0 WHERE userId=?").run(user.id);
  assert.equal((await second("session")).user, null);
  await second("create", { title: "Expired" }, 401);
});

test("membership, invitation expiry, downgrade and cascading deletion stay room-scoped", async () => {
  const owner = client(),
    member = client(),
    stranger = client();
  const { user } = await signup(owner, "Host");
  const { user: guest } = await signup(member, "Member");
  await signup(stranger, "Other");
  const { room } = await owner("create", { title: "Private" });
  const { room: other } = await owner("create", { title: "Unrelated" });
  const key = { roomId: room.id };
  const sync = { ...key, userId: guest.id, clientId: "tab" };
  await owner("leave", key, 400);
  await owner("access", { ...key, userId: user.id, role: "remove" }, 400);
  await owner("invite", { ...key, role: "owner" }, 400);
  await member("join", key, 403);
  const expired = await owner("invite", { ...key, role: "editor" });
  db.prepare("UPDATE invites SET expires=0 WHERE roomId=?").run(room.id);
  await member("join", expired, 403);
  const valid = await owner("invite", { ...key, role: "editor" });
  await member("join", valid);
  await stranger("join", valid, 403);
  await member("room", { roomId: other.id }, 403);
  for (const action of ["rename", "invite", "access", "delete"]) {
    await member(
      action,
      { ...key, title: "Denied", role: "editor", userId: guest.id },
      403,
    );
  }
  const before = await member("sync", sync);
  const queued = edit(apply(new Y.Doc(), before), "offline");
  const unrelated = await owner("invite", { roomId: other.id, role: "viewer" });
  const stale = await owner("invite", { ...key, role: "editor" });
  await owner("access", { ...key, userId: guest.id, role: "viewer" });
  await stranger("join", stale, 403);
  await stranger("join", unrelated);
  await member("sync", { ...sync, update: queued }, 403);
  const current = await member("sync", sync);
  assert.equal(current.role, "viewer");
  assert.equal(current.update, before.update);
  await owner("rename", { ...key, title: "New title" });
  assert.deepEqual(
    (await member("list")).rooms.map((r) => r.title),
    ["New title"],
  );
  await member("leave", key);
  await member("sync", sync, 403);
  assert.deepEqual((await member("list")).rooms, []);
  await member("join", await owner("invite", { ...key, role: "editor" }));
  await member("sync", { ...sync, update: queued });
  const doomed = await owner("invite", { ...key, role: "viewer" });
  await owner("delete", key);
  await stranger("join", doomed, 403);
  for (const table of [
    "updates",
    "members",
    "invites",
    "activity",
    "presence",
  ]) {
    assert.equal(
      db.prepare("SELECT 1 FROM " + table + " WHERE roomId=?").get(room.id),
      undefined,
      table,
    );
  }
  assert.equal(
    (await stranger("room", { roomId: other.id })).room.title,
    "Unrelated",
  );
});
test("comments are signed by the server, and only their author or the owner removes them", async () => {
  const host = client(),
    member = client(),
    third = client();
  const { user: hostUser } = await signup(host, "NoteHost");
  const { user: author } = await signup(member, "NoteAuthor");
  const { user: stranger } = await signup(third, "NoteOther");
  const { room } = await host("create", { title: "Notes" });
  const roomId = room.id;
  for (const send of [member, third])
    await send("join", await host("invite", { roomId, role: "editor" }));
  // Send one change made against the current server copy.
  async function change(send, user, edit) {
    const sync = { roomId, userId: user.id, clientId: user.name };
    const doc = apply(new Y.Doc(), await send("sync", sync));
    const vector = Y.encodeStateVector(doc);
    edit(doc.getMap("comments"));
    const update = encode(Y.encodeStateAsUpdate(doc, vector));
    apply(doc, await send("sync", { ...sync, update }));
    return doc.getMap("comments").toJSON();
  }
  const forged = { name: hostUser.name, userId: hostUser.id };
  const note = { quote: "", body: "Check", time: 1 };
  const signed = { ...note, name: author.name, userId: author.id };
  assert.deepEqual(
    await change(member, author, (map) => map.set("a", { ...note, ...forged })),
    { a: signed },
  );
  assert.deepEqual(await change(third, stranger, (map) => map.delete("a")), {
    a: signed,
  });
  assert.deepEqual(await change(host, hostUser, (map) => map.delete("a")), {});
  const state = db.prepare("SELECT state FROM rooms WHERE id=?").get(roomId);
  const replay = new Y.Doc();
  for (const { payload } of db
    .prepare("SELECT payload FROM updates WHERE roomId=? ORDER BY id")
    .all(roomId))
    Y.applyUpdate(replay, payload);
  const saved = new Y.Doc();
  Y.applyUpdate(saved, state.state);
  assert.deepEqual(
    replay.getMap("comments").toJSON(),
    saved.getMap("comments").toJSON(),
  );
});

test("reject malformed batches and roll back a late failure across state, history, activity and presence", async (t) => {
  const send = client();
  const { user } = await signup(send, "Atomic");
  const { room } = await send("create", { title: "Atomic" });
  const sync = { roomId: room.id, userId: user.id, clientId: "main" };
  const initial = await send("sync", sync);
  const update = edit(apply(new Y.Doc(), initial), "committed once");
  function snapshot() {
    return [
      db.prepare("SELECT * FROM rooms WHERE id=?").get(room.id),
      ...["updates", "activity", "presence"].map((table) =>
        db
          .prepare("SELECT * FROM " + table + " WHERE roomId=? ORDER BY rowid")
          .all(room.id),
      ),
    ];
  }
  const before = snapshot();
  const malformed = new Y.Doc();
  malformed.getXmlFragment("content").insert(0, [new Y.XmlText("no parent")]);
  for (const bad of [
    { clientId: " " },
    { cursor: "x".repeat(4097) },
    { update: 123 },
    { update: "/w==" },
    { update: update + "!" },
    { update: encode(Y.encodeStateAsUpdate(malformed)) },
    { update, vector: "/w==" },
    { update, vector: "AA==!" },
  ]) {
    await send("sync", { ...sync, ...bad }, 400);
    assert.deepEqual(snapshot(), before);
  }
  // Fail the final write, after updating both the snapshot and the replay log.
  db.exec(
    "CREATE TEMP TRIGGER fail_presence BEFORE INSERT ON presence BEGIN SELECT RAISE(ABORT, 'simulated write failure'); END",
  );
  const log = t.mock.method(console, "error", () => {});
  try {
    const result = await send("sync", { ...sync, update }, 500);
    assert.doesNotMatch(result.error, /simulated write failure/);
    assert.match(
      String(log.mock.calls[0].arguments[1]),
      /simulated write failure/,
    );
  } finally {
    log.mock.restore();
    db.exec("DROP TRIGGER fail_presence");
  }
  assert.deepEqual(snapshot(), before);
  await send("sync", { ...sync, update });
  const committed = snapshot();
  assert.equal(committed[1].length, 2);
  assert.equal(committed[2].length, 2);
  assert.match(
    apply(new Y.Doc(), await send("sync", sync))
      .getXmlFragment("content")
      .toString(),
    /committed once/,
  );
});

test("offline changes converge after reopening SQLite, including retry after a lost response", async () => {
  const writer = client(),
    peer = client();
  const { user: a } = await signup(writer, "Local");
  const { user: b } = await signup(peer, "Remote");
  const { room } = await writer("create", { title: "Reopen" });
  const roomId = room.id;
  await peer("join", await writer("invite", { roomId, role: "editor" }));
  const A = { roomId, userId: a.id, clientId: "primary" },
    B = { roomId, userId: b.id, clientId: "secondary" };
  const local = apply(new Y.Doc(), await writer("sync", A));
  const remote = apply(new Y.Doc(), await peer("sync", B));
  const offline = edit(local, "queued");
  const online = edit(remote, "live");
  const cursor = { anchor: 3, head: 4 };
  await peer("sync", { ...B, update: online, cursor });
  const observers = await writer("sync", { ...A, clientId: "other-tab" });
  assert.deepEqual(observers.peers.find((p) => p.id === b.id).cursor, cursor);
  assert.ok(observers.peers.some((p) => p.clientId === A.clientId));
  db.prepare("UPDATE presence SET seen=0 WHERE roomId=?").run(roomId);
  await startServer();
  assert.deepEqual((await writer("session")).user, a);
  const upload = {
    ...A,
    update: offline,
    vector: encode(Y.encodeStateVector(local)),
  };
  assert.deepEqual((await writer("sync", upload)).peers, []);
  // Simulate losing the response after commit. Move the timestamp backwards
  // so this assertion never depends on two requests landing in the same ms.
  db.prepare("UPDATE rooms SET updatedAt=? WHERE id=?").run(
    "2020-01-01T00:00:00.000Z",
    roomId,
  );
  await startServer();
  apply(local, await writer("sync", upload));
  assert.equal(
    (await writer("room", { roomId })).room.updatedAt,
    "2020-01-01T00:00:00.000Z",
  );
  apply(
    remote,
    await peer("sync", { ...B, vector: encode(Y.encodeStateVector(remote)) }),
  );
  assert.deepEqual(Y.encodeStateAsUpdate(local), Y.encodeStateAsUpdate(remote));
  assert.match(
    local.getXmlFragment("content").toString(),
    /^<paragraph>(queuedlive|livequeued)<\/paragraph>$/,
  );
  const rows = db
    .prepare("SELECT payload FROM updates WHERE roomId=? ORDER BY id")
    .all(roomId);
  assert.equal(rows.length, 3);
  const replay = new Y.Doc();
  for (const { payload } of rows) Y.applyUpdate(replay, payload);
  assert.deepEqual(Y.encodeStateAsUpdate(replay), Y.encodeStateAsUpdate(local));
  assert.equal(
    (await writer("sync", { ...A, vector: encode(Y.encodeStateVector(local)) }))
      .update,
    encode(Y.encodeStateAsUpdate(new Y.Doc())),
  );
});

test("Vercel requires configured production, checks the canonical origin and rejects oversized saves before commit", async (t) => {
  const site = "https://syncroom.example.org";
  const headers = { host: "syncroom.example.org", origin: site };
  const setup = {
    VERCEL: "1",
    VERCEL_ENV: "preview",
    VERCEL_TARGET_ENV: "production",
    SYNCROOM_BACKEND: "supabase",
    SUPABASE_URL: "https://supabase.example.org",
    SYNCROOM_SITE_URL: site,
    NEXT_PUBLIC_SITE_URL: site,
    SYNCROOM_CUTOVER: "confirmed",
    NEXT_PUBLIC_SUPABASE_URL: "https://supabase.example.org",
    SUPABASE_PUBLISHABLE_KEY: "example-public",
    SYNCROOM_SUPABASE_SECRET_KEY: "example-private",
  };
  const prior = Object.keys(setup).map((name) => [name, process.env[name]]);
  t.after(() => {
    for (const [name, value] of prior) {
      if (value === undefined) delete process.env[name];
      else process.env[name] = value;
    }
  });
  Object.assign(process.env, setup);
  const doc = new Y.Doc();
  doc.getXmlFragment("content").insert(0, [new Y.XmlElement("paragraph")]);
  const state = encode(Y.encodeStateAsUpdate(doc));
  let commits = 0;
  const provider = t.mock.method(globalThis, "fetch", async (url, init) => {
    if (url.endsWith("/auth/v1/user"))
      return Response.json({
        id: "actor",
        email: "actor@example.org",
        email_confirmed_at: "2026-01-01T00:00:00Z",
      });
    if (url.includes("/storage/v1/bucket/"))
      return Response.json({ public: false });
    // PostgREST answers this way until live-sync-v2.sql is installed.
    if (url.endsWith("/rpc/syncroom_v2_poll"))
      return Response.json({ code: "PGRST202" }, { status: 404 });
    const { p_input: input } = JSON.parse(init.body);
    if (input.action === "cutover") return Response.json({ fenced: true });
    if (input.action === "health") return Response.json({ ok: true });
    if (input.action === "sync")
      return Response.json({ state, role: "owner", peers: [], version: 0 });
    if (input.action === "commit") {
      commits++;
      return Response.json({ version: 1 });
    }
    throw Error("Unexpected RPC");
  });
  const endpoint = async (name) =>
    import("../" + dirs.at(-1) + "/app/api/" + name + "/route.mjs");
  const health = await endpoint("health");
  const files = await endpoint("files");
  const callback = await endpoint("auth/callback");
  const sync = JSON.stringify({
    action: "sync",
    editorVersion,
    roomId: "123456789abc",
    clientId: "tab",
    userId: "actor",
  });
  const req = new NextRequest(site + "/api/auth/callback", { headers });
  assert.equal((await files.POST(req)).status, 503);
  assert.equal((await callback.GET(req)).status, 503);
  for (const [stage, backend] of [
    ["preview", "supabase"],
    ["development", "sqlite"],
    ["", "supabase"],
    ["production", ""],
    ["production", "sqlite"],
  ]) {
    process.env.VERCEL_ENV = stage;
    process.env.SYNCROOM_BACKEND = backend;
    assert.equal((await raw(sync, headers)).status, 503);
    assert.equal((await health.GET()).status, 503);
  }
  process.env.SYNCROOM_BACKEND = "supabase";
  process.env.VERCEL_TARGET_ENV = "staging";
  assert.equal((await raw(sync, headers)).status, 503);
  process.env.VERCEL_TARGET_ENV = "production";
  delete process.env.SYNCROOM_SUPABASE_SECRET_KEY;
  assert.equal((await raw(sync, headers)).status, 503);
  process.env.SYNCROOM_SUPABASE_SECRET_KEY = setup.SYNCROOM_SUPABASE_SECRET_KEY;
  assert.equal(
    (
      await raw(sync, {
        ...headers,
        host: "preview.example.org",
        "x-forwarded-host": headers.host,
      })
    ).status,
    403,
  );
  assert.equal(
    (await raw(sync, { ...headers, origin: "https://wrong.example.org" }))
      .status,
    403,
  );
  assert.equal((await raw("x".repeat(4_400_001), headers)).status, 413);
  assert.equal(provider.mock.callCount(), 0);
  assert.equal((await health.GET()).status, 200);
  const proxy = new NextRequest("http://internal:3000/api/local", {
    method: "POST",
    headers: { ...headers, "content-type": "application/json" },
    body: sync,
  });
  assert.equal((await POST(proxy)).status, 200);
  const upload = new NextRequest(site + "/api/files?roomId=123456789abc", {
    method: "POST",
    headers,
    body: new Uint8Array(4_000_001),
  });
  assert.equal((await files.POST(upload)).status, 413);
  const sendUpdate = (update) =>
    raw(
      JSON.stringify({
        ...JSON.parse(sync),
        packed: true,
        update: gzipSync(update).toString("base64"),
      }),
      headers,
    );
  // What counts is the size a tab has to download, compressed and in base64.
  assert.equal((await sendUpdate(largeState(5_900_000))).status, 413);
  assert.equal(commits, 0);
  const large = await sendUpdate(largeState(4_000_000));
  assert.equal(large.status, 200);
  assert.equal(commits, 1);
  const reply = await large.text();
  assert.ok(reply.length < 4_400_000, "Reply of " + reply.length + " bytes");
  assert.ok(JSON.parse(reply).capacity > 0.6);
});

function largeState(size) {
  const doc = new Y.Doc();
  const line = new Y.XmlElement("paragraph");
  const text = new Y.XmlText();
  doc.getXmlFragment("content").insert(0, [line]);
  line.insert(0, [text]);
  // Hexadecimal digits halve when compressed, like dense formatted text.
  text.insert(0, randomBytes(size / 2).toString("hex"));
  return Y.encodeStateAsUpdate(doc);
}
const zipped = (bytes) => ({
  state: gzipSync(bytes).toString("base64"),
  packed: true,
});

test("an upload becomes a whole document or nothing, and unchanged documents are not sent again", async () => {
  const owner = client();
  const { user } = await signup(owner, "Uploader");
  const state = largeState(5_000_000);
  const { room } = await owner("create", { title: "Large", ...zipped(state) });
  const tab = { roomId: room.id, userId: user.id, clientId: "a" };
  const opened = await owner("sync", tab);
  assert.equal(opened.packed, true);
  assert.deepEqual(
    Y.encodeStateAsUpdate(
      apply(new Y.Doc(), {
        update: gunzipSync(Buffer.from(opened.update, "base64")),
      }),
    ),
    state,
  );
  const idle = await owner("sync", { ...tab, known: opened.version });
  assert.equal(idle.update, undefined);
  assert.equal(idle.version, opened.version);

  const wrongRoot = new Y.Doc();
  wrongRoot.getXmlFragment("content").insert(0, [new Y.XmlElement("p")]);
  wrongRoot.getMap("comments").set("forged", { name: "Someone else" });
  for (const [fields, status] of [
    [{ state: "" }, 400],
    [{ state: "not base64!" }, 400],
    [{ state: encode("not a document") }, 400],
    [{ state: encode("not compressed"), packed: true }, 400],
    [{ state: encode(Y.encodeStateAsUpdate(new Y.Doc())) }, 400],
    [{ state: encode(Y.encodeStateAsUpdate(wrongRoot)) }, 400],
    [zipped(largeState(8_100_000)), 413],
    // Small on the wire, far over the limit once unpacked.
    [zipped(Buffer.alloc(200_000_000)), 413],
  ])
    await owner("create", { title: "Refused", ...fields }, status);
  assert.deepEqual(
    (await owner("list")).rooms.map((r) => r.title),
    ["Large"],
  );
});

test("pictures need membership, cannot run as pages, and follow a restored copy", async () => {
  const { GET, POST: send } = await import(
    "../" + dirs.at(-1) + "/app/api/files/route.mjs"
  );
  const owner = client();
  const viewer = client();
  const stranger = client();
  await signup(owner, "PictureOwner");
  const { user: guest } = await signup(viewer, "PictureViewer");
  await signup(stranger, "PictureStranger");
  const { room } = await owner("create", { title: "Pictures" });
  await viewer(
    "join",
    await owner("invite", { roomId: room.id, role: "viewer" }),
  );
  const key = randomUUID() + "-document-picture.png";
  const call = (send, who, body, { roomId = room.id, name = key } = {}) =>
    send(
      new NextRequest(
        "https://localhost/api/files?" +
          new URLSearchParams({ roomId, picture: name }),
        {
          method: body ? "POST" : "GET",
          headers: {
            cookie: who.cookie(),
            host: "localhost",
            origin: "https://localhost",
          },
          body,
        },
      ),
    );
  const page = Buffer.from("<script>alert(1)</script>");
  assert.equal((await call(send, viewer, page)).status, 403);
  assert.equal((await call(send, stranger, page)).status, 403);
  assert.equal((await call(send, owner, page)).status, 200);
  // A repeat after a lost reply keeps the first bytes.
  assert.equal((await call(send, owner, Buffer.from("other"))).status, 200);
  for (const name of ["x.html", "../" + key, key.replace("png", "svg")])
    assert.equal((await call(send, owner, page, { name })).status, 400);
  const big = Buffer.alloc(6_000_000);
  assert.equal((await call(send, owner, big)).status, 413);
  const shown = await call(GET, viewer);
  assert.equal(shown.status, 200);
  assert.equal(shown.headers.get("content-type"), "image/png");
  assert.equal(shown.headers.get("x-content-type-options"), "nosniff");
  assert.deepEqual(Buffer.from(await shown.arrayBuffer()), page);
  assert.equal((await call(GET, stranger)).status, 403);

  const versionId = randomUUID();
  await owner("saveVersion", { roomId: room.id, versionId, name: "One" });
  const { roomId } = await owner("restoreVersion", {
    roomId: room.id,
    versionId,
    requestId: randomUUID(),
  });
  assert.equal((await call(GET, owner, null, { roomId })).status, 200);
  assert.equal((await call(GET, viewer, null, { roomId })).status, 403);
  await owner("access", { roomId: room.id, userId: guest.id, role: "remove" });
  assert.equal((await call(GET, viewer)).status, 403);
  await owner("delete", { roomId: room.id });
  assert.equal(
    db.prepare("SELECT count(*) AS n FROM pictures").get().n,
    1,
    "Only the copy keeps its picture",
  );
});
