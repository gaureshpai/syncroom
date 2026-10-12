import assert from "node:assert/strict";
import { randomUUID } from "node:crypto";
import { test } from "node:test";
import type { SupabaseClient } from "@supabase/supabase-js";
import { RoomApi, parseSnapshot } from "../features/rooms/api";
import { roomKey } from "../features/rooms/queries";
import { database, identity, owner } from "./database";

const snapshot = {
  id: "abcdefgh",
  title: "Notes",
  role: "owner",
  members: [
    {
      id: "alice",
      email: "alice@example.com",
      role: "owner",
      joined_at: "2026-10-01T00:00:00Z",
    },
  ],
  changelog: [],
};
test("snapshot decoder rejects missing roles, malformed collections and timestamps", () => {
  assert.equal(parseSnapshot(snapshot).members[0].role, "owner");
  for (const value of [
    null,
    [],
    { ...snapshot, role: undefined },
    { ...snapshot, members: {} },
    {
      ...snapshot,
      members: [{ ...snapshot.members[0], joined_at: "invalid" }],
    },
  ])
    assert.throws(() => parseSnapshot(value));
});
test("RPC boundary normalizes joins, propagates errors, and attaches cancellation", async () => {
  const calls: unknown[] = [];
  const signal = new AbortController().signal;
  const client = {
    rpc(name: string, args: unknown) {
      calls.push([name, args]);
      return Object.assign(Promise.resolve({ data: snapshot, error: null }), {
        abortSignal(value: AbortSignal) {
          assert.equal(value, signal);
          return Promise.resolve({ data: snapshot, error: null });
        },
      });
    },
  } as unknown as SupabaseClient;
  const api = new RoomApi(client);
  await api.join(" ABCDEFGH ", "password");
  await api.snapshot("abcdefgh", signal);
  assert.deepEqual(calls[0], [
    "join_room",
    { p_room_id: "abcdefgh", p_password: "password" },
  ]);
  const bad = new RoomApi({
    rpc: async () => ({ error: { message: "Not a member" } }),
  } as unknown as SupabaseClient);
  await assert.rejects(bad.snapshot("abcdefgh"), /Not a member/);
  assert.notDeepEqual(roomKey("alice", "abcdefgh"), roomKey("bob", "abcdefgh"));
});

test("legacy non-object changelog details retain events without relaxing snapshot validation", () => {
  const entry = {
    id: "event",
    email: "alice@example.com",
    action: "document_edited",
    details: { words: "3" },
    created_at: "2026-10-01T00:00:00Z",
  };
  for (const details of [null, [], ["legacy"], "legacy", 12, false]) {
    const result = parseSnapshot({
      ...snapshot,
      changelog: [{ ...entry, details }],
    });
    assert.deepEqual(result.changelog[0].details, {});
    assert.equal(result.changelog[0].action, entry.action);
    assert.equal(result.changelog[0].id, entry.id);
  }
  assert.deepEqual(
    parseSnapshot({ ...snapshot, changelog: [entry] }).changelog[0].details,
    entry.details,
  );
  for (const invalid of [
    null,
    { ...entry, created_at: "invalid" },
    { ...entry, id: null },
  ])
    assert.throws(() => parseSnapshot({ ...snapshot, changelog: [invalid] }));
});

test("actual PostgreSQL snapshots with historical arbitrary JSON details remain readable", async () => {
  const db = await database();
  try {
    await identity(db, owner);
    await db.query("select public.create_room('abcdefgh', 'Legacy room', $1)", [
      randomUUID(),
    ]);
    for (const details of [null, ["legacy"], "legacy", 12])
      await db.query(
        "insert into public.room_changelog(room_id,user_id,action,details) values('abcdefgh',$1,'document_edited',$2::jsonb)",
        [owner, JSON.stringify(details)],
      );
    const result = await db.query<{ value: unknown }>(
      "select public.get_room_snapshot('abcdefgh') as value",
    );
    const parsed = parseSnapshot(result.rows[0].value);
    assert.equal(
      parsed.changelog.filter((event) => event.action === "document_edited")
        .length,
      4,
    );
    assert.ok(
      parsed.changelog.every(
        (event) => !Array.isArray(event.details) && event.details !== null,
      ),
    );
  } finally {
    await db.close();
  }
});
