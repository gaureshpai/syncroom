// A disposable hosted stack for one process: the production Next server, the
// real SQL in PGlite, and stand-ins for Supabase Auth, PostgREST and Realtime.
import assert from "node:assert/strict";
import { fork } from "node:child_process";
import { createHmac, randomUUID, timingSafeEqual } from "node:crypto";
import { once } from "node:events";
import { readFileSync } from "node:fs";
import { createServer } from "node:http";
import { createRequire } from "node:module";
import { setTimeout as wait } from "node:timers/promises";
import { PGlite } from "@electric-sql/pglite";
import { pgcrypto } from "@electric-sql/pglite/contrib/pgcrypto";
import { editorVersion } from "../lib/editor-version";
import { openRoom } from "../lib/room-session";

const require = createRequire(import.meta.url);
const { WebSocketServer } = require("next/dist/compiled/ws");
// tsx loads the room code as CommonJS. Share its Yjs, since two copies break.
export const Y = require("yjs");
const read = (name) =>
  readFileSync(new URL("../supabase/" + name, import.meta.url), "utf8");
export const liveSql = read("live-sync-v2.sql");
const loopback = "127.0.0.1";
const people = ["owner", "editor", "other"].map((name) => ({
  id: randomUUID(),
  name,
  token: randomUUID(),
}));
export const [owner, editor, other] = people;

export async function until(check, what, limit = 15000) {
  for (const end = Date.now() + limit; ; await wait(20)) {
    if (await check()) return;
    if (Date.now() > end) throw Error("Timed out waiting for " + what);
  }
}

async function database() {
  const db = new PGlite({ extensions: { pgcrypto } });
  await db.exec(`
    create role anon; create role authenticated; create role service_role;
    create schema auth; create schema realtime;
    create table auth.users(id uuid primary key,email text,email_confirmed_at timestamptz,raw_user_meta_data jsonb);
    create table realtime.messages(id bigint generated always as identity,
      topic text not null, extension text not null, event text, payload jsonb, private boolean);
    alter table realtime.messages enable row level security;
    grant usage on schema realtime to authenticated;
    grant select on realtime.messages to authenticated;
    create function realtime.topic() returns text language sql stable as
      $$ select nullif(current_setting('realtime.topic',true),'') $$;
    create function realtime.send(payload jsonb, event text, topic text, private boolean default true)
      returns void language sql as
      $$ insert into realtime.messages(topic,extension,event,payload,private) values(topic,'broadcast',event,payload,private) $$;
    create table public.rooms(id text); create table public.room_members(id text);
    create table public.yjs_documents(id text); create table public.room_changelog(id text);
    create table public.room_invites(id text); create table public.yjs_updates(id text);
  `);
  for (const { id, name } of people)
    await db.query("insert into auth.users values($1,$2,now(),$3)", [
      id,
      name + "@example.org",
      { name },
    ]);
  await db.exec(read("standalone-v2.sql"));
  await db.exec(read("fresh-start.sql"));
  return db;
}

/** Accept what Realtime accepts: a current HS256 token with a role. */
function claims(token, secret) {
  try {
    const [head, body, signature] = token.split(".");
    const expected = createHmac("sha256", secret)
      .update(head + "." + body)
      .digest();
    if (!timingSafeEqual(Buffer.from(signature, "base64url"), expected))
      return null;
    const data = JSON.parse(Buffer.from(body, "base64url"));
    return data.exp > Date.now() / 1000 && data.role ? data : null;
  } catch {
    return null;
  }
}

/** Enough of Storage for private files: save, read, look up and copy. */
function storage(req, res, pathname, data, objects) {
  const json = (status, body) => {
    res.writeHead(status, { "content-type": "application/json" });
    res.end(JSON.stringify(body));
  };
  const [, action, key] =
    pathname.match(
      /^\/storage\/v1\/object\/(?:(copy|info|authenticated|list)\/?)?(?:syncroom-v2-files\/?(.*))?$/,
    ) ?? [];
  if (action === "copy") {
    const { sourceKey, destinationKey } = JSON.parse(data);
    if (!objects.has(sourceKey)) return json(404, {});
    if (objects.has(destinationKey)) return json(409, {});
    objects.set(destinationKey, objects.get(sourceKey));
    return json(200, { Key: destinationKey });
  }
  if (action === "list") {
    const { prefix } = JSON.parse(data);
    return json(
      200,
      [...objects.keys()]
        .filter((name) => name.startsWith(prefix))
        .map((name) => ({ name: name.slice(prefix.length) })),
    );
  }
  if (req.method === "POST") {
    if (objects.has(key)) return json(409, {});
    objects.set(key, data);
    return json(200, { Key: key });
  }
  if (!objects.has(key)) return json(404, {});
  if (action === "info") return json(200, { size: objects.get(key).length });
  res.writeHead(200, { "content-type": "application/octet-stream" });
  res.end(objects.get(key));
}

function gateway(db, secret) {
  const calls = [];
  const sockets = new Set();
  const joins = [];
  const objects = new Map();
  const state = {
    calls,
    joins,
    sockets,
    objects,
    denySockets: false,
    busyCopies: 0,
  };
  // Realtime decides at join time by reading messages as the token's role.
  async function mayListen(topic, data) {
    return db.transaction(async (tx) => {
      await tx.query("select set_config('request.jwt.claims',$1,true)", [
        JSON.stringify(data),
      ]);
      await tx.query("select set_config('realtime.topic',$1,true)", [topic]);
      await tx.exec(
        "insert into realtime.messages(topic,extension) values('probe','broadcast'); set local role " +
          (data.role === "authenticated" ? "authenticated" : "anon"),
      );
      let allowed = false;
      try {
        const { rows } = await tx.query(
          "select 1 from realtime.messages where topic='probe'",
        );
        allowed = rows.length > 0;
      } catch {}
      await tx.rollback();
      return allowed;
    });
  }
  async function deliver() {
    const { rows } = await db.query(
      "delete from realtime.messages returning topic,event,payload,private,id",
    );
    rows.sort((a, b) => a.id - b.id);
    for (const { topic, event, payload } of rows) {
      state.announced = (state.announced ?? 0) + 1;
      for (const { socket, channels } of sockets) {
        const ref = channels.get(topic);
        if (ref !== undefined)
          socket.send(
            JSON.stringify([
              ref,
              null,
              "realtime:" + topic,
              "broadcast",
              { type: "broadcast", event, payload },
            ]),
          );
      }
    }
  }
  const server = createServer(async (req, res) => {
    const reply = (status, body) => {
      const text = JSON.stringify(body);
      res.writeHead(status, { "content-type": "application/json" });
      res.end(text);
      return text.length;
    };
    try {
      const { pathname } = new URL(req.url, "http://" + loopback);
      const chunks = [];
      for await (const chunk of req) chunks.push(chunk);
      if (pathname === "/auth/v1/user") {
        const person = people.find(
          (p) => req.headers.authorization === "Bearer " + p.token,
        );
        if (!person) return reply(401, {});
        return reply(200, {
          id: person.id,
          email: person.name + "@example.org",
          email_confirmed_at: "2026-01-01T00:00:00Z",
          user_metadata: { name: person.name },
        });
      }
      if (pathname === "/storage/v1/bucket/syncroom-v2-files")
        return reply(200, { public: false });
      if (pathname === "/storage/v1/object/copy" && state.busyCopies-- > 0)
        return reply(429, {});
      if (pathname.startsWith("/storage/v1/object/"))
        return storage(req, res, pathname, Buffer.concat(chunks), objects);
      const [, name] = pathname.match(/^\/rest\/v1\/rpc\/(\w+)$/) ?? [];
      assert.match(name ?? "", /^syncroom_v2(_poll)?$/);
      const { p_actor: actor, p_input: input } = JSON.parse(
        Buffer.concat(chunks),
      );
      let result;
      try {
        result = await db.transaction(async (tx) => {
          await tx.exec("set local role service_role");
          const { rows } = await tx.query(
            `select public.${name}($1::uuid,$2::jsonb) as result`,
            [actor, JSON.stringify(input)],
          );
          return rows[0].result;
        });
      } catch (error) {
        if (error.code === "42883") {
          calls.push({ name, missing: true, bytes: 0 });
          return reply(404, { code: "PGRST202" });
        }
        throw error;
      }
      const bytes = reply(200, result);
      calls.push({ name, action: input.action, actor, bytes });
      await deliver();
    } catch (error) {
      console.error("Fixture gateway failed", error);
      reply(500, {});
    }
  });
  const upgrade = new WebSocketServer({ noServer: true });
  server.on("upgrade", (req, socket, head) => {
    const url = new URL(req.url, "http://" + loopback);
    if (state.denySockets || url.pathname !== "/realtime/v1/websocket")
      return socket.destroy();
    upgrade.handleUpgrade(req, socket, head, (ws) => {
      const entry = { socket: ws, channels: new Map() };
      sockets.add(entry);
      ws.on("close", () => sockets.delete(entry));
      ws.on("message", async (raw) => {
        const [joinRef, ref, topic, event, payload] = JSON.parse(raw);
        const answer = (status, response = {}) =>
          ws.send(
            JSON.stringify([
              joinRef,
              ref,
              topic,
              "phx_reply",
              { status, response },
            ]),
          );
        const room = topic.replace(/^realtime:/, "");
        if (event === "phx_join" || event === "access_token") {
          const data = claims(payload.access_token, secret);
          const allowed =
            !!data &&
            (event === "access_token" || payload.config?.private === true) &&
            (await mayListen(room, data));
          joins.push({ event, room, allowed, data });
          if (!allowed) {
            entry.channels.delete(room);
            if (event === "phx_join")
              return answer("error", { reason: "Unauthorized" });
            return ws.send(
              JSON.stringify([joinRef, null, topic, "phx_close", {}]),
            );
          }
          if (event === "phx_join") {
            entry.channels.set(room, joinRef);
            answer("ok", { postgres_changes: [] });
          }
          return;
        }
        if (event === "phx_leave") entry.channels.delete(room);
        answer("ok");
      });
    });
  });
  return { server, state };
}

/** Start everything. The optional SQL and signing key are left to each test. */
export async function start({ live = true, secret = "", env = {} } = {}) {
  const db = await database();
  if (live) await db.exec(liveSql);
  const { server, state } = gateway(db, secret);
  server.listen(0, loopback);
  await once(server, "listening");
  const api = "http://" + loopback + ":" + server.address().port;
  const worker = fork(new URL("./live-server.mjs", import.meta.url), [], {
    execArgv: [],
    env: {
      ...process.env,
      NODE_ENV: "production",
      NEXT_TELEMETRY_DISABLED: "1",
      SYNCROOM_SITE_MODE: "editor",
      SYNCROOM_BACKEND: "supabase",
      SYNCROOM_CUTOVER: "confirmed",
      SUPABASE_URL: api,
      NEXT_PUBLIC_SUPABASE_URL: api,
      SUPABASE_PUBLISHABLE_KEY: "sb_publishable_fixture",
      NEXT_PUBLIC_SUPABASE_PUBLISHABLE_KEY: "sb_publishable_fixture",
      SYNCROOM_SUPABASE_SECRET_KEY: "sb_secret_fixture",
      SYNCROOM_REALTIME_SIGNING_KEY: secret,
      SYNCROOM_INVITE_EMAIL: "",
      ...env,
    },
  });
  const [site] = await Promise.race([
    once(worker, "message"),
    once(worker, "exit").then(() => {
      throw Error("Next stopped during startup. Run pnpm build first.");
    }),
  ]);
  const post = (person, body, init = {}) =>
    fetch(site + "/api/local", {
      method: "POST",
      ...init,
      headers: {
        "content-type": "application/json",
        origin: site,
        cookie: "syncroom-access=" + person.token,
      },
      body: typeof body === "string" ? body : JSON.stringify(body),
    });
  async function act(person, action, fields = {}, status = 200) {
    const response = await post(person, { action, editorVersion, ...fields });
    const body = await response.json();
    assert.equal(response.status, status, action + " " + JSON.stringify(body));
    return body;
  }
  async function share(role = "editor", person = editor, roomId) {
    roomId ??= (await act(owner, "create", { title: "Live" })).room.id;
    const { token } = await act(owner, "invite", {
      roomId,
      role,
      email: person.name + "@example.org",
    });
    await act(person, "join", { token });
    return roomId;
  }

  /** The room code a browser tab runs, with its own storage and network. */
  const tabs = new Set();
  function tab(person, roomId, storage = new Storage()) {
    const events = new EventTarget();
    const self = {
      view: { doc: null, role: "", peers: [], error: "", status: "" },
      storage,
      requests: 0,
      reopened: 0,
      offline: false,
      loseReply: false,
      cursor: null,
      schema: undefined,
    };
    const connect = () =>
      openRoom({
        roomId,
        userId: person.id,
        hosted: true,
        key: `syncroom:supabase:outbox:${person.id}:${roomId}:`,
        cursor: () => self.cursor,
        onChange: (changes) => Object.assign(self.view, changes),
        onReopen: () => {
          self.reopened++;
          Object.assign(self.view, { doc: null, role: "", status: "" });
          room = connect();
        },
        storage: () => storage,
        events,
        request: async (_path, init) => {
          self.requests++;
          if (self.offline) throw TypeError("offline");
          let { body } = init;
          if (self.rewrite)
            body = JSON.stringify(self.rewrite(JSON.parse(body)));
          self.sent = JSON.parse(body);
          const response = await post(person, body, { signal: init.signal });
          if (self.loseReply) {
            self.loseReply = false;
            await response.arrayBuffer();
            throw TypeError("connection lost");
          }
          return response;
        },
      });
    let room = connect();
    self.online = () => {
      self.offline = false;
      events.dispatchEvent(new Event("online"));
    };
    self.close = () => {
      tabs.delete(self);
      room.close();
    };
    self.move = (cursor) => {
      self.cursor = cursor;
      room.moved();
    };
    self.text = () => self.view.doc?.getXmlFragment("content").toString() ?? "";
    self.notes = () => self.view.doc.getMap("comments").toJSON();
    self.type = (value) => {
      const node = self.view.doc.getXmlFragment("content").get(0);
      self.view.doc.transact(() => {
        const text = new Y.XmlText();
        node.insert(node.length, [text]);
        text.insert(0, value);
      });
    };
    self.saved = () => until(() => self.view.status === "Saved", "Saved");
    self.shows = (value, limit) =>
      until(() => self.text().includes(value), JSON.stringify(value), limit);
    tabs.add(self);
    return self;
  }
  async function stop() {
    for (const open of [...tabs]) open.close();
    const closed = once(worker, "exit");
    worker.kill("SIGKILL");
    await closed;
    for (const { socket } of state.sockets) socket.terminate();
    server.closeAllConnections();
    server.close();
    await db.close();
  }
  return { db, state, site, post, act, share, tab, stop };
}

/** Enough of localStorage for the outbox, including Object.keys and quota. */
export class Storage {
  static full = new WeakSet();
  getItem(key) {
    return Object.hasOwn(this, key) ? this[key] : null;
  }
  setItem(key, value) {
    if (Storage.full.has(this)) throw new DOMException("QuotaExceededError");
    this[key] = value;
  }
  removeItem(key) {
    delete this[key];
  }
}
