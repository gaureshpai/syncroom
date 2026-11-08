import assert from "node:assert/strict";
import test from "node:test";
import * as Y from "yjs";
import { createRoomTitleReader } from "../lib/room-title";

test("actual remote Yjs metadata retains the last valid title and recovers on a valid rename", () => {
  const sender = new Y.Doc();
  const receiver = new Y.Doc();
  const metadata = receiver.getMap<unknown>("metadata");
  const readTitle = createRoomTitleReader("Initial room");
  const titles: string[] = [];
  metadata.observe(() => titles.push(readTitle(metadata.get("title"))));
  let vector = Y.encodeStateVector(receiver);
  for (const value of [
    " Last valid title ",
    { hostile: true },
    null,
    42,
    ["array"],
    " ",
    "x",
    "x".repeat(81),
    " Valid recovery ",
  ]) {
    sender.getMap<unknown>("metadata").set("title", value);
    Y.applyUpdate(receiver, Y.encodeStateAsUpdate(sender, vector));
    vector = Y.encodeStateVector(receiver);
  }
  assert.deepEqual(titles, [
    "Last valid title",
    ...Array(7).fill("Last valid title"),
    "Valid recovery",
  ]);
  const fresh = new Y.Doc();
  Y.applyUpdate(fresh, Y.encodeStateAsUpdate(receiver));
  assert.equal(
    createRoomTitleReader("Initial room")(
      fresh.getMap("metadata").get("title"),
    ),
    "Valid recovery",
  );
  sender.destroy();
  receiver.destroy();
  fresh.destroy();
});

test("malformed durable metadata uses a safe hydration fallback without rewriting the CRDT", () => {
  const stored = new Y.Doc();
  stored.getMap("metadata").set("title", { nested: ["untrusted"] });
  const fresh = new Y.Doc();
  Y.applyUpdate(fresh, Y.encodeStateAsUpdate(stored));
  const value = fresh.getMap("metadata").get("title");
  assert.equal(
    createRoomTitleReader("Database title")(value),
    "Database title",
  );
  assert.equal(createRoomTitleReader(undefined)(value), "Untitled room");
  assert.deepEqual(fresh.getMap("metadata").get("title"), {
    nested: ["untrusted"],
  });
  stored.destroy();
  fresh.destroy();
});
