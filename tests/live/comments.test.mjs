import assert from "node:assert/strict";
import { after, before, test } from "node:test";
import { setTimeout as wait } from "node:timers/promises";
import {
  editor,
  other,
  owner,
  start,
  until,
  Y,
} from "../../scripts/live-fixture.mjs";

let app;
before(async () => {
  app = await start();
});
after(() => app.stop());

const note = (person, body, extra = {}) => ({
  name: person.name,
  quote: "",
  body,
  time: 1,
  userId: person.id,
  ...extra,
});
async function room() {
  const roomId = await app.share();
  await app.share("editor", other, roomId);
  const tabs = [owner, editor, other].map((who) => app.tab(who, roomId));
  await Promise.all(tabs.map((tab) => tab.saved()));
  const write = (tab, id, value) => {
    const map = tab.view.doc.getMap("comments");
    if (value === null) map.delete(id);
    else map.set(id, value);
  };
  const agree = (id, check) =>
    until(() => tabs.every((tab) => check(tab.notes()[id])), "comment " + id);
  const close = () => {
    for (const tab of tabs) tab.close();
  };
  return { roomId, tabs, write, agree, close };
}

test("a comment always carries the name of the account that sent it", async () => {
  const { tabs, write, agree, close } = await room();
  const [, b] = tabs;
  write(b, "honest", note(editor, "mine"));
  await agree("honest", (n) => n?.name === "editor");
  b.type("text in the same update");
  write(b, "forged", note(owner, "not from the owner"));
  await agree("forged", (n) => n?.name === "editor" && n.userId === editor.id);
  // An older tab sends no author. It is recorded, not refused.
  write(b, "older", { name: "editor", quote: "", body: "old tab", time: 2 });
  await agree("older", (n) => n?.userId === editor.id);
  write(b, "broken", { name: 12 });
  await until(() => !("broken" in b.notes()), "malformed comment dropped");
  await Promise.all(tabs.map((tab) => tab.shows("text in the same update")));
  close();
});

test("only the author or the room owner can remove a comment, and nobody can rewrite one", async () => {
  const { tabs, write, agree, close } = await room();
  const [a, b, c] = tabs;
  write(b, "one", note(editor, "keep me"));
  write(b, "two", note(editor, "author removes"));
  write(b, "three", note(editor, "owner removes"));
  await agree("three", (n) => n?.body === "owner removes");
  c.type("typed alongside");
  write(c, "one", null);
  await a.shows("typed alongside");
  await agree("one", (n) => n?.body === "keep me" && n.name === "editor");
  write(c, "one", note(editor, "words put in their mouth"));
  await agree("one", (n) => n?.body === "keep me");
  // Removing and re-adding under one's own name is a rewrite too.
  c.view.doc.transact(() => {
    write(c, "one", null);
    write(c, "one", note(other, "taken over"));
  });
  await agree("one", (n) => n?.body === "keep me" && n.name === "editor");
  write(b, "two", null);
  await agree("two", (n) => n === undefined);
  write(a, "three", null);
  await agree("three", (n) => n === undefined);
  await Promise.all(tabs.map((tab) => tab.saved()));
  close();
});

test("corrections survive a lost reply and match the saved history", async () => {
  const { roomId, tabs, write, agree, close } = await room();
  const [a, b] = tabs;
  b.loseReply = true;
  write(b, "forged", note(owner, "sent twice"));
  await agree("forged", (n) => n?.name === "editor");
  await Promise.all(tabs.map((tab) => tab.saved()));
  await wait(300);
  const { rows } = await app.db.query(
    "select payload from syncroom_v2_private.updates where room_id=$1 order by version",
    [roomId],
  );
  assert.equal(rows.length, 2, "The retry saved nothing new");
  const replay = new Y.Doc();
  for (const { payload } of rows) Y.applyUpdate(replay, payload);
  assert.deepEqual(replay.getMap("comments").toJSON(), a.notes());
  close();
});

test("comments from before authors were recorded can still be resolved", async () => {
  const { roomId, tabs, write, agree, close } = await room();
  const doc = new Y.Doc();
  Y.applyUpdate(doc, Y.encodeStateAsUpdate(tabs[0].view.doc));
  doc
    .getMap("comments")
    .set("old", { name: "someone", quote: "", body: "before", time: 3 });
  await app.db.query(
    "update syncroom_v2_private.rooms set state=$1, version=version+1 where id=$2",
    [Y.encodeStateAsUpdate(doc), roomId],
  );
  await agree("old", (n) => n?.name === "someone");
  write(tabs[2], "old", null);
  await agree("old", (n) => n === undefined);
  close();
});

/** Send bytes a normal tab would never make, as one signed-in person. */
async function craft(person, roomId, update) {
  return app.act(person, "sync", {
    roomId,
    userId: person.id,
    clientId: "crafted",
    update: Buffer.from(update).toString("base64"),
  });
}

for (const [who, victim] of [
  ["another editor", 1],
  ["the owner", 0],
])
  test(`changes held back until ${who} types are not credited to them`, async () => {
    const { roomId, tabs, write, agree, close } = await room();
    const target = tabs[victim];
    const person = [owner, editor][victim];
    write(tabs[1], "one", note(editor, "keep me"));
    await agree("one", (n) => n?.body === "keep me");
    await Promise.all(tabs.map((tab) => tab.saved()));
    // Predict the target's next edit, and build on it before it exists.
    const doc = new Y.Doc();
    Y.applyUpdate(doc, Y.encodeStateAsUpdate(target.view.doc));
    const start = Y.encodeStateVector(doc);
    const ahead = new Y.Doc();
    Y.applyUpdate(ahead, Y.encodeStateAsUpdate(doc));
    ahead.clientID = target.view.doc.clientID;
    const node = ahead.getXmlFragment("content").get(0);
    ahead.transact(() => node.insert(node.length, [new Y.XmlText()]));
    const predicted = Y.encodeStateVector(ahead);
    const attacker = new Y.Doc();
    Y.applyUpdate(attacker, Y.encodeStateAsUpdate(ahead));
    attacker.transact(() => {
      const body = attacker.getXmlFragment("content").get(0);
      body.insert(body.length, [new Y.XmlText()]);
      attacker.getMap("comments").set("fake", note(person, "I quit"));
      attacker.getMap("comments").delete("one");
    });
    // Leave out the predicted item, so the server has to hold the rest back.
    await craft(other, roomId, Y.encodeStateAsUpdate(attacker, predicted));
    assert.notDeepEqual(start, predicted);
    assert.ok(!("fake" in tabs[2].notes()));
    target.type("ordinary typing");
    await Promise.all(tabs.map((tab) => tab.shows("ordinary typing")));
    await Promise.all(tabs.map((tab) => tab.saved()));
    await wait(1500);
    for (const tab of tabs) {
      assert.equal(tab.notes().one?.body, "keep me");
      assert.equal(tab.notes().one.name, "editor");
      const fake = tab.notes().fake;
      assert.ok(!fake || (fake.name === "Unknown author" && !fake.userId));
    }
    close();
  });

test("odd values already in a room neither block edits nor grow its history", async () => {
  const { roomId, tabs, close } = await room();
  const doc = new Y.Doc();
  Y.applyUpdate(doc, Y.encodeStateAsUpdate(tabs[0].view.doc));
  const map = doc.getMap("comments");
  map.set("nothing", null);
  map.set("no-time", note(editor, "odd", { time: Number.NaN }));
  await app.db.query(
    "update syncroom_v2_private.rooms set state=$1, version=version+1 where id=$2",
    [Y.encodeStateAsUpdate(doc), roomId],
  );
  const same = Y.encodeStateAsUpdate(doc);
  const { version } = await craft(editor, roomId, same);
  assert.equal((await craft(editor, roomId, same)).version, version);
  tabs[1].type("still editable");
  await tabs[0].shows("still editable");
  close();
});
