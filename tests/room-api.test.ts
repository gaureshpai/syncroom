import assert from "node:assert/strict";
import { test } from "node:test";
import type { SupabaseClient } from "@supabase/supabase-js";
import { RoomApi, parseSnapshot } from "../features/rooms/api";
import { roomKey } from "../features/rooms/queries";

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
