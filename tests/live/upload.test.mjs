import assert from "node:assert/strict";
import { randomBytes, randomUUID } from "node:crypto";
import { after, before, test } from "node:test";
import { gzipSync } from "node:zlib";
import { editor, other, owner, start, Y } from "../../scripts/live-fixture.mjs";

let app;
before(async () => {
  app = await start();
});
after(() => app.stop());

function uploaded(size, picture) {
  const doc = new Y.Doc();
  const text = new Y.XmlText();
  const line = new Y.XmlElement("paragraph");
  doc.getXmlFragment("content").insert(0, [line]);
  line.insert(0, [text]);
  if (size) text.insert(0, randomBytes(size / 2).toString("hex"));
  if (picture) {
    const image = new Y.XmlElement("image");
    image.setAttribute("file", picture);
    line.insert(1, [image]);
  }
  const state = Y.encodeStateAsUpdate(doc);
  return { state: gzipSync(state).toString("base64"), packed: true };
}
const file = (person, roomId, picture, body) =>
  fetch(app.site + "/api/files?" + new URLSearchParams({ roomId, picture }), {
    method: body ? "POST" : "GET",
    headers: { origin: app.site, cookie: "syncroom-access=" + person.token },
    body,
  });

test("a large upload stays editable by two people without rereading it for each change", async () => {
  const { room } = await app.act(owner, "create", {
    title: "Large",
    ...uploaded(4_000_000),
  });
  await app.share("editor", editor, room.id);
  const a = app.tab(owner, room.id);
  const b = app.tab(editor, room.id);
  await Promise.all([a.saved(), b.saved()]);
  a.type("[warm]");
  await b.shows("[warm]");
  app.state.calls.length = 0;
  for (const i of [1, 2, 3]) {
    a.type(`[a${i}]`);
    await b.shows(`[a${i}]`);
    b.type(`[b${i}]`);
    await a.shows(`[b${i}]`);
  }
  await Promise.all([a.saved(), b.saved()]);
  assert.equal(a.text(), b.text());
  const read = app.state.calls.reduce((sum, call) => sum + call.bytes, 0);
  assert.ok(read < 1_000_000, "Read " + read + " bytes from the database");
  // Access is still decided by the database, not by the copy kept in memory.
  await app.act(owner, "access", {
    roomId: room.id,
    userId: editor.id,
    role: "remove",
  });
  await app.act(
    editor,
    "sync",
    { roomId: room.id, userId: editor.id, clientId: "x", known: 1 },
    403,
  );
  a.close();
  b.close();
});

test("hosted pictures stay with the members of their document and its restored copy", async () => {
  const key = randomUUID() + "-document-picture.png";
  const { room } = await app.act(owner, "create", {
    title: "Pictures",
    ...uploaded(0, key),
  });
  await app.share("viewer", editor, room.id);
  const bytes = Buffer.from("picture");
  assert.equal((await file(editor, room.id, key, bytes)).status, 403);
  assert.equal((await file(other, room.id, key, bytes)).status, 403);
  assert.equal((await file(owner, room.id, key, bytes)).status, 200);
  // The first reply may have been lost.
  assert.equal((await file(owner, room.id, key, bytes)).status, 200);
  const shown = await file(editor, room.id, key);
  assert.equal(shown.headers.get("content-type"), "image/png");
  assert.equal(await shown.text(), "picture");
  assert.equal((await file(other, room.id, key)).status, 403);
  const listed = await fetch(app.site + "/api/files?roomId=" + room.id, {
    headers: { cookie: "syncroom-access=" + owner.token },
  });
  assert.deepEqual((await listed.json()).keys, [], "Not an attachment");

  const versionId = randomUUID();
  const version = { roomId: room.id, versionId };
  await app.act(owner, "saveVersion", { ...version, name: "One" });
  const restore = { ...version, requestId: randomUUID() };
  app.state.busyCopies = 1;
  await app.act(owner, "restoreVersion", restore, 503);
  const { roomId } = await app.act(owner, "restoreVersion", restore);
  await app.act(owner, "restoreVersion", restore);
  assert.equal(await (await file(owner, roomId, key)).text(), "picture");
  assert.equal((await file(editor, roomId, key)).status, 403);
});

test("a hosted upload that is not a document creates nothing", async () => {
  const before = (await app.act(owner, "list")).rooms.length;
  for (const state of ["", "%%%", Buffer.from("text").toString("base64")])
    await app.act(owner, "create", { title: "Broken", state }, 400);
  assert.equal((await app.act(owner, "list")).rooms.length, before);
});
