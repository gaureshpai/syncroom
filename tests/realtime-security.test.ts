import assert from "node:assert/strict";
import { test } from "node:test";
import type { SupabaseClient } from "@supabase/supabase-js";
import { roomRealtimeClient } from "../lib/room-realtime";
import { database, identity, outsider, owner } from "./database";

test("provider compatibility client forces private, namespaced channels without mutation", () => {
  const calls: unknown[] = [];
  const client = {
    channel: (...args: unknown[]) => {
      calls.push(args);
      return {};
    },
    removeChannel() {
      return this;
    },
  } as unknown as SupabaseClient;
  const original = client.channel;
  const scoped = roomRealtimeClient(client);
  scoped.channel("abcdefgh", {
    config: { private: false, broadcast: { self: true } },
  });
  assert.deepEqual(calls, [
    ["room:abcdefgh", { config: { private: true, broadcast: { self: true } } }],
  ]);
  assert.equal(client.channel, original);
  assert.equal(scoped.removeChannel({} as never), client);
});

test("Realtime policies isolate outsiders, wrong topics and nonbroadcast traffic", async () => {
  const db = await database();
  try {
    await identity(db, owner);
    await db.query(
      "select public.create_room('abcdefgh', 'Notes', 'password123')",
    );
    await db.exec(
      "insert into realtime.messages values ('broadcast'), ('presence')",
    );
    await db.exec("set role authenticated");
    await db.query(
      "select set_config('realtime.topic', 'room:abcdefgh', false)",
    );
    assert.equal(
      (await db.query("select * from realtime.messages")).rows.length,
      1,
    );
    await db.exec("insert into realtime.messages values ('broadcast')");
    await assert.rejects(
      db.exec("insert into realtime.messages values ('presence')"),
      /row-level security/,
    );
    await identity(db, outsider);
    assert.equal(
      (await db.query("select * from realtime.messages")).rows.length,
      0,
    );
    await assert.rejects(
      db.exec("insert into realtime.messages values ('broadcast')"),
      /row-level security/,
    );
    await identity(db, owner);
    await db.query("select set_config('realtime.topic', 'abcdefgh', false)");
    assert.equal(
      (await db.query("select * from realtime.messages")).rows.length,
      0,
    );
  } finally {
    await db.close();
  }
});
