import assert from "node:assert/strict";
import { after, before, test } from "node:test";
import { setTimeout as wait } from "node:timers/promises";
import {
  editor,
  liveSql,
  other,
  owner,
  start,
  Storage,
  Y,
  until,
} from "../../scripts/live-fixture.mjs";

let app;
before(async () => {
  app = await start();
});
after(() => app.stop());

const reads = () => app.state.calls.filter((c) => /poll/.test(c.name));

test("a saved delta with a missing parent stays local until the parent arrives", async () => {
  const roomId = await app.share();
  const a = app.tab(owner, roomId);
  await a.saved();
  const scratch = new Y.Doc();
  Y.applyUpdate(scratch, Y.encodeStateAsUpdate(a.view.doc));
  const deltas = [];
  scratch.on("update", (u) => deltas.push(Buffer.from(u).toString("base64")));
  const line = new Y.XmlElement("paragraph");
  scratch.getXmlFragment("content").insert(0, [line]);
  line.insert(0, [new Y.XmlText("dependent text")]);
  const store = new Storage();
  const prefix = `syncroom:supabase:outbox:${editor.id}:${roomId}:tab:`;
  store.setItem(prefix + "1", deltas[1]);
  const b = app.tab(editor, roomId, store);
  await until(() => b.view.status === "Check local edits", "incomplete draft");
  assert.match(b.view.error, /earlier changes/);
  assert.equal(store.getItem(prefix + "1"), deltas[1]);
  assert.equal(a.text().includes("dependent text"), false);
  b.close();
  store.setItem(prefix + "0", deltas[0]);
  const reopened = app.tab(editor, roomId, store);
  await reopened.saved();
  await a.shows("dependent text");
  assert.equal(Object.keys(store).length, 0);
  assert.equal(a.text().split("dependent text").length, 2);
  reopened.close();
  a.close();
});

test("an idle tab polls without downloading the document again", async () => {
  const roomId = await app.share();
  const a = app.tab(owner, roomId);
  await a.saved();
  const large = "x".repeat(100_000);
  a.type(large);
  await a.saved();
  const b = app.tab(editor, roomId);
  await b.shows(large);
  await wait(200);
  app.state.calls.length = 0;
  await wait(4000);
  const idle = reads();
  assert.ok(idle.length >= 4, "Both tabs keep checking");
  for (const { bytes } of idle)
    assert.ok(bytes < 2000, "Idle poll moved " + bytes + " bytes");
  // The next real edit still arrives in both directions.
  b.type("after idle");
  await a.shows("after idle");
  a.type("and back");
  await b.shows("and back");
  assert.equal(a.text(), b.text());
  a.close();
  b.close();
});

test("two people editing at once keep every edit, offline and after lost replies", async () => {
  const roomId = await app.share();
  const a = app.tab(owner, roomId);
  const b = app.tab(editor, roomId);
  await Promise.all([a.saved(), b.saved()]);
  for (let i = 0; i < 12; i++) {
    a.type(`[a${i}]`);
    b.type(`[b${i}]`);
    await wait(60);
  }
  await Promise.all([a.shows("[b11]"), b.shows("[a11]")]);
  b.offline = true;
  b.type("[offline]");
  a.loseReply = true;
  a.type("[lost]");
  await b.shows("[offline]");
  await wait(300);
  assert.ok(!a.text().includes("[offline]"));
  // Close the offline tab. Its edits must survive in this browser.
  b.close();
  assert.ok(Object.keys(b.storage).length > 0);
  const again = app.tab(editor, roomId, b.storage);
  await Promise.all([a.shows("[offline]"), again.shows("[lost]")]);
  await Promise.all([a.saved(), again.saved()]);
  assert.equal(a.text(), again.text());
  for (let i = 0; i < 12; i++)
    for (const token of [`[a${i}]`, `[b${i}]`])
      assert.equal(a.text().split(token).length, 2, token);
  assert.equal(a.text().split("[lost]").length, 2);
  assert.deepEqual(Object.keys(again.storage), []);
  a.close();
  again.close();
});

test("role changes and removal still take effect on the lighter poll", async () => {
  const roomId = await app.share();
  const a = app.tab(owner, roomId);
  const b = app.tab(editor, roomId);
  await Promise.all([a.saved(), b.saved()]);
  await app.act(owner, "access", { roomId, userId: editor.id, role: "viewer" });
  await until(() => b.view.role === "viewer", "viewer role");
  await app.act(owner, "access", { roomId, userId: editor.id, role: "remove" });
  await until(() => b.view.status === "Disconnected", "removal");
  assert.equal(b.view.doc, null);
  await app.act(
    other,
    "sync",
    { roomId, userId: other.id, clientId: "x", known: 0 },
    403,
  );
  a.close();
  b.close();
});

test("quota recovery persists missing prerequisites before a later edit", async () => {
  const room = await app.share();
  const a = app.tab(owner, room);
  await a.saved();
  a.offline = true;
  Storage.full.add(a.storage);
  a.type("missing prefix");
  Storage.full.delete(a.storage);
  a.type("after quota");
  assert.ok(Object.keys(a.storage).length);
  a.close();
  const b = app.tab(owner, room, a.storage);
  await b.shows("missing prefix");
  await b.shows("after quota");
  await b.saved();
  assert.equal(Object.keys(a.storage).length, 0);
  b.close();
});

test("a full browser store keeps the tab's edits and says so", async () => {
  const roomId = await app.share();
  const a = app.tab(owner, roomId);
  await a.saved();
  Storage.full.add(a.storage);
  a.offline = true;
  a.type("only here");
  await until(() => /keep tab open/i.test(a.view.status), "storage warning");
  a.online();
  await a.saved();
  a.close();
});

test("without the new SQL the site behaves as before, then picks it up", async () => {
  const old = await start({ live: false });
  try {
    const roomId = await old.share();
    const a = old.tab(owner, roomId);
    const b = old.tab(editor, roomId);
    await Promise.all([a.saved(), b.saved()]);
    a.type("from a");
    b.type("from b");
    await Promise.all([a.shows("from b"), b.shows("from a")]);
    assert.equal(a.text(), b.text());
    // Look for the optional function once per check window, not on every poll.
    assert.ok(old.state.calls.filter((c) => c.missing).length <= 4);
    assert.ok(old.state.calls.filter((c) => c.action === "sync").length > 4);
    await old.db.exec(liveSql + liveSql);
    b.type("later");
    await a.shows("later");
  } finally {
    await old.stop();
  }
});
