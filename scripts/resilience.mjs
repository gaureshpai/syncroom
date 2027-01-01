import assert from "node:assert/strict";
import { fork } from "node:child_process";
import { createHash } from "node:crypto";
import { once } from "node:events";
import {
  constants,
  copyFileSync,
  existsSync,
  mkdtempSync,
  readFileSync,
  statSync,
} from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { DatabaseSync } from "node:sqlite";
import { setTimeout as sleep } from "node:timers/promises";
import * as Y from "yjs";
import { editorVersion } from "../lib/editor-version.ts";
import { unpack } from "../lib/packed.ts";
import { checkpoint } from "./sqlite-checkpoint.mjs";

const enc = (x) => Buffer.from(x).toString("base64");
const root = mkdtempSync(join(tmpdir(), "syncroom-drill-"));
const original = join(root, "source.sqlite");
let url;
async function serve(file, fn, abrupt = false) {
  const child = fork(new URL("./test-server.mjs", import.meta.url), [], {
    windowsHide: true,
    env: { ...process.env, SYNCROOM_DB: file, NEXT_TELEMETRY_DISABLED: "1" },
  });
  const done = once(child, "exit");
  try {
    const [port] = await Promise.race([
      once(child, "message"),
      done.then(() => {
        throw Error("Startup failed");
      }),
    ]);
    url = "http://127.0.0.1:" + port + "/api/local";
    await fn();
  } finally {
    if (child.connected) child.send(abrupt ? "crash" : "stop");
    const [code] = await done;
    assert.equal(code, abrupt ? 17 : 0);
  }
}
const password = "synthetic-password";
async function account(i, action = "signup") {
  let cookie = "";
  async function post(action, data = {}, status = 200) {
    const res = await fetch(url, {
      method: "POST",
      headers: { "Content-Type": "application/json", cookie },
      body: JSON.stringify({ action, editorVersion, ...data }),
      signal: AbortSignal.timeout(12000),
    });
    const result = await res.json();
    assert.equal(res.status, status, action + " " + result.error);
    if (res.headers.has("set-cookie"))
      cookie = res.headers.get("set-cookie").split(";")[0];
    return result;
  }
  const { user } = await post(action, {
    email: "writer" + i + "@example.org",
    name: "Writer" + i,
    password,
  });
  return { post, id: user.id, doc: new Y.Doc(), i };
}
let roomId;
async function sync(c, update, status = 200) {
  const r = await c.post(
    "sync",
    {
      roomId,
      userId: c.id,
      clientId: "client" + c.i,
      vector: enc(Y.encodeStateVector(c.doc)),
      update,
    },
    status,
  );
  if (r.update) Y.applyUpdate(c.doc, await unpack(r.update, r.packed));
  return r;
}
const body = (c) => c.doc.getXmlFragment("content").get(0);
function edit(c, value) {
  const vector = Y.encodeStateVector(c.doc);
  const t = new Y.XmlText();
  body(c).insert(body(c).length, [t]);
  t.insert(0, value);
  return enc(Y.encodeStateAsUpdate(c.doc, vector));
}
async function load() {
  const count = 16,
    duration = 120000,
    latencies = [],
    expected = new Set();
  const clients = [];
  for (let i = 0; i < count; i++) {
    const c = await account(i);
    clients.push(c);
    if (!i)
      roomId = (await c.post("create", { title: "Load", password })).room.id;
    else await c.post("join", { roomId, password });
    await sync(c);
  }
  const start = performance.now();
  await Promise.all(
    clients.map(async (c) => {
      let n = 0;
      while (performance.now() - start < duration) {
        const begin = performance.now();
        const token = "[" + c.i + "-" + n + "]";
        n++;
        expected.add(token);
        await sync(c, edit(c, token));
        const elapsed = performance.now() - begin;
        latencies.push(elapsed);
        await sleep(Math.max(0, 450 - elapsed));
      }
    }),
  );
  const elapsed = performance.now() - start;
  let reference;
  for (const c of clients) {
    await sync(c);
    const text = body(c).toString();
    reference ??= text;
    assert.equal(text, reference);
    const tokens = text.match(/\[\d+-\d+\]/g) ?? [];
    assert.equal(tokens.length, expected.size);
    assert.deepEqual(new Set(tokens), expected);
  }
  latencies.sort((a, b) => a - b);
  const pct = (p) => Math.round(latencies[Math.floor(latencies.length * p)]);
  console.log(
    JSON.stringify({
      clients: count,
      seconds: elapsed / 1000,
      writes: expected.size,
      perSecond: (expected.size * 1000) / elapsed,
      p50: pct(0.5),
      p95: pct(0.95),
      p99: pct(0.99),
      max: Math.round(latencies.at(-1)),
      converged: true,
    }),
  );
}
function verify(file) {
  const db = new DatabaseSync(file, { readOnly: true });
  try {
    assert.equal(
      db.prepare("PRAGMA integrity_check").get().integrity_check,
      "ok",
    );
    assert.equal(db.prepare("PRAGMA foreign_key_check").all().length, 0);
    const doc = new Y.Doc();
    for (const row of db
      .prepare("SELECT payload FROM updates WHERE roomId=? ORDER BY id")
      .iterate(roomId))
      Y.applyUpdate(doc, row.payload);
    const state = db
      .prepare("SELECT state FROM rooms WHERE id=?")
      .get(roomId).state;
    const snapshot = new Y.Doc();
    Y.applyUpdate(snapshot, state);
    assert.equal(
      doc.getXmlFragment("content").toString(),
      snapshot.getXmlFragment("content").toString(),
    );
    assert.deepEqual(
      doc.getMap("comments").toJSON(),
      snapshot.getMap("comments").toJSON(),
    );
    console.log(
      "Integrity, foreign keys, history replay OK, state bytes",
      state.length,
    );
  } finally {
    db.close();
  }
}
function copy(from, to) {
  for (const ext of ["", "-wal", "-shm"])
    if (existsSync(from + ext))
      copyFileSync(from + ext, to + ext, constants.COPYFILE_EXCL);
}
const hash = (file) =>
  createHash("sha256").update(readFileSync(file)).digest("hex");
async function restore() {
  let untouched;
  const backup = join(root, "backup.sqlite"),
    restored = join(root, "restored.sqlite");
  await serve(original, async () => {
    const owner = await account(0),
      viewer = await account(1);
    untouched = (await owner.post("create", { title: "Untouched" })).room.id;
    roomId = (await owner.post("create", { title: "Original", password })).room
      .id;
    const { token } = await owner.post("invite", { roomId, role: "viewer" });
    await viewer.post("join", { token });
    await sync(owner);
    edit(owner, "Baseline");
    owner.doc.getMap("comments").set("one", {
      name: "Writer0",
      body: "Saved note",
      quote: "Baseline",
      time: 1,
    });
    await sync(owner, enc(Y.encodeStateAsUpdate(owner.doc)));
    owner.doc.getMap("comments").set("second", {
      name: "Writer0",
      body: "Another note",
      quote: "Baseline",
      time: 2,
    });
    await sync(owner, enc(Y.encodeStateAsUpdate(owner.doc)));
  });
  const destination = join(root, "checkpoint");
  const verified = await checkpoint(original, destination);
  assert.equal(verified.rooms, 2);
  assert.ok(verified.updates > verified.compactedUpdates);
  await assert.rejects(checkpoint(original, destination), { code: "EEXIST" });
  assert.equal(verified.compactedUpdates, 2);
  for (const file of [
    original,
    join(destination, "rehearsal.sqlite"),
    join(destination, "compact.sqlite"),
  ]) {
    const db = new DatabaseSync(file, { readOnly: true });
    try {
      const row = db
        .prepare("select state from rooms where id=?")
        .get(untouched);
      const history = db
        .prepare("select payload from updates where roomId=?")
        .all(untouched);
      assert.deepEqual(
        history.map((r) => r.payload),
        file.endsWith("compact.sqlite") ? [row.state] : [],
      );
    } finally {
      db.close();
    }
  }
  // Only corrupt a disposable copy. Losing a real edit must still stop the drill.
  const damaged = join(root, "damaged.sqlite");
  copy(join(destination, "rehearsal.sqlite"), damaged);
  const broken = new DatabaseSync(damaged);
  try {
    broken
      .prepare(
        "delete from updates where roomId=? and id=(select max(id) from updates where roomId=?)",
      )
      .run(roomId, roomId);
    await assert.rejects(
      checkpoint(damaged, join(root, "partial")),
      /Incomplete history/,
    );
    broken.prepare("delete from updates where roomId=?").run(roomId);
  } finally {
    broken.close();
  }
  await assert.rejects(
    checkpoint(damaged, join(root, "rejected")),
    /Incomplete history/,
  );
  verify(join(destination, "rehearsal.sqlite"));
  copy(join(destination, "compact.sqlite"), backup);
  const checksum = hash(backup);
  await serve(original, async () => {
    const c = await account(0, "login");
    await sync(c);
    await sync(c, edit(c, "Later"));
  });
  copy(backup, restored);
  verify(restored);
  await serve(restored, async () => {
    const owner = await account(0, "login"),
      viewer = await account(1, "login");
    assert.equal(
      (await owner.post("room", { roomId: untouched })).room.title,
      "Untouched",
    );
    assert.equal((await owner.post("room", { roomId })).room.title, "Original");
    assert.equal((await sync(viewer)).role, "viewer");
    assert.equal(body(viewer).toString(), "<paragraph>Baseline</paragraph>");
    assert.equal(viewer.doc.getMap("comments").get("one").body, "Saved note");
    assert.equal(
      viewer.doc.getMap("comments").get("second").body,
      "Another note",
    );
    await sync(viewer, edit(viewer, "Denied"), 403);
    await sync(owner);
    await sync(owner, edit(owner, "AfterRestore"));
  });
  await serve(
    restored,
    async () => {
      const c = await account(0, "login");
      await sync(c);
      assert.equal(
        body(c).toString(),
        "<paragraph>BaselineAfterRestore</paragraph>",
      );
      await sync(c, edit(c, "AckBeforeExit"));
    },
    true,
  );
  assert.ok(statSync(restored + "-wal").size > 0);
  const recovered = join(root, "wal-copy.sqlite");
  copy(restored, recovered);
  await serve(recovered, async () => {
    const c = await account(0, "login");
    await sync(c);
    assert.equal(
      body(c).toString(),
      "<paragraph>BaselineAfterRestoreAckBeforeExit</paragraph>",
    );
  });
  verify(recovered);
  await serve(original, async () => {
    const c = await account(0, "login");
    await sync(c);
    assert.equal(body(c).toString(), "<paragraph>BaselineLater</paragraph>");
  });
  assert.equal(hash(backup), checksum);
  console.log(
    "Backup, restore, independent writes, restart, abrupt exit, WAL recovery and backup hash OK",
  );
}
console.log(root);
if (process.argv.includes("--load")) {
  await serve(original, load);
  verify(original);
} else await restore();
