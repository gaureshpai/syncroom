import assert from "node:assert/strict";
import { test } from "node:test";
import * as Y from "yjs";
import type { RoomConnection } from "../lib/yjs-room";
import { replaceRoomText } from "../lib/yjs-room";
import { deliverInvites, inviteEmails } from "../features/invites/client";
import { database, identity, member, owner } from "./database";

test("minimal edits preserve Unicode through encoded CRDT updates", () => {
  const doc = new Y.Doc();
  const text = doc.getText("document");
  const room = { doc, text } as RoomConnection;
  for (const value of [
    "hello",
    "hello world",
    "hi world",
    "😀",
    "😃",
    "a🧑‍💻b",
    "a🧑‍🔬b",
    "",
  ]) {
    replaceRoomText(room, value);
    const peer = new Y.Doc();
    Y.applyUpdate(peer, Y.encodeStateAsUpdate(doc));
    assert.equal(peer.getText("document").toString(), value);
    peer.destroy();
  }
  doc.destroy();
});
test("invite batches validate every recipient and isolate per-email delivery failures", async () => {
  assert.deepEqual(
    inviteEmails("A@example.com, a@example.com; b@example.com"),
    ["a@example.com", "b@example.com"],
  );
  assert.throws(() => inviteEmails("a@example.com bad@"));
  assert.throws(() =>
    inviteEmails(
      Array.from({ length: 21 }, (_, i) => `${i}@example.com`).join(","),
    ),
  );
  let calls = 0;
  const result = await deliverInvites(
    "abcdefgh",
    ["a@example.com", "b@example.com"],
    "token",
    async () => {
      calls++;
      if (calls === 1) throw new Error("offline");
      return new Response("{}");
    },
  );
  assert.equal(result.sent, 1);
  assert.equal(result.failed.length, 1);
  await assert.rejects(
    deliverInvites("abcdefgh", ["a@example.com"], ""),
    /expired/,
  );
});
test("deleting a member retains the document history they authored", async () => {
  const db = await database();
  try {
    await identity(db, owner);
    await db.query(
      "select public.create_room('abcdefgh','Notes','password123')",
    );
    await identity(db, member);
    await db.query("select public.join_room('abcdefgh','password123')");
    await db.query("select public.append_room_update($1,'abcdefgh','AAA=')", [
      crypto.randomUUID(),
    ]);
    await db.query("delete from auth.users where id=$1", [member]);
    assert.equal(
      (await db.query("select * from public.yjs_updates")).rows.length,
      1,
    );
  } finally {
    await db.close();
  }
});
