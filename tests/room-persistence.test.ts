import assert from "node:assert/strict";
import { test } from "node:test";
import * as Y from "yjs";
import type { SupabaseClient } from "@supabase/supabase-js";
import {
  decodeUpdate,
  encodeUpdate,
  RoomPersistence,
} from "../lib/room-persistence";
import { database, identity, outsider, owner } from "./database";

function memoryStore() {
  const rows: { sequence: number; state: string; id: string; room: string }[] =
    [];
  let fail = false;
  const client = {
    from(table: string) {
      let room = "",
        cursor = 0;
      const builder = {
        select() {
          return builder;
        },
        eq(_column: string, value: string) {
          room = value;
          return builder;
        },
        gt(_column: string, value: number) {
          cursor = value;
          return builder;
        },
        order() {
          return builder;
        },
        async limit(limit: number) {
          return {
            data: rows
              .filter((r) => r.room === room && r.sequence > cursor)
              .slice(0, limit),
            error: null,
          };
        },
        async maybeSingle() {
          assert.equal(table, "yjs_documents");
          return { data: null, error: null };
        },
      };
      return builder;
    },
    async rpc(
      name: string,
      args: { p_id: string; p_room: string; p_state: string },
    ) {
      assert.equal(name, "append_room_update");
      if (fail) return { error: { code: "network" } };
      if (!rows.some((r) => r.id === args.p_id))
        rows.push({
          sequence: rows.length + 1,
          id: args.p_id,
          room: args.p_room,
          state: args.p_state,
        });
      return { error: null };
    },
  } as unknown as SupabaseClient;
  return {
    rows,
    client,
    setFail(value: boolean) {
      fail = value;
    },
  };
}

test("concurrent durable edits survive reload without overwriting each other", async () => {
  const store = memoryStore();
  const a = new Y.Doc(),
    b = new Y.Doc(),
    reloaded = new Y.Doc();
  const p1 = new RoomPersistence("abcdefgh", a, store.client, () => {}, 60000);
  const p2 = new RoomPersistence("abcdefgh", b, store.client, () => {}, 60000);
  try {
    await Promise.all([p1.ready, p2.ready]);
    a.getText("document").insert(0, "Alice");
    b.getText("document").insert(0, "Bob");
    await Promise.all([p1.flush(), p2.flush()]);
    assert.equal(store.rows.length, 2);
    for (const row of store.rows)
      Y.applyUpdate(reloaded, decodeUpdate(row.state));
    await Promise.all([p1.pull(), p2.pull()]);
    assert.equal(
      a.getText("document").toString(),
      b.getText("document").toString(),
    );
    assert.equal(
      a.getText("document").toString(),
      reloaded.getText("document").toString(),
    );
    assert.match(reloaded.getText("document").toString(), /Alice/);
    assert.match(reloaded.getText("document").toString(), /Bob/);
  } finally {
    await Promise.all([p1.destroy(), p2.destroy()]);
    a.destroy();
    b.destroy();
    reloaded.destroy();
  }
});

test("failed writes remain retryable and only acknowledgements mark saved", async () => {
  const store = memoryStore();
  const doc = new Y.Doc();
  const states: string[] = [];
  const persistence = new RoomPersistence(
    "abcdefgh",
    doc,
    store.client,
    (s) => states.push(s),
    60000,
  );
  try {
    await persistence.ready;
    store.setFail(true);
    doc.getText("document").insert(0, "unsaved");
    await persistence.flush();
    assert.equal(states.at(-1), "error");
    assert.equal(store.rows.length, 0);
    store.setFail(false);
    await persistence.flush();
    assert.equal(states.at(-1), "saved");
    assert.equal(store.rows.length, 1);
    doc.getText("document").insert(7, "!");
    await persistence.destroy();
    assert.equal(store.rows.length, 2);
    const count = states.length;
    doc.getText("document").insert(0, "late");
    assert.equal(states.length, count);
  } finally {
    await persistence.destroy();
    doc.destroy();
  }
});

test("delta loading paginates beyond the database response cap", async () => {
  const store = memoryStore();
  const source = new Y.Doc(),
    loaded = new Y.Doc();
  const update = encodeUpdate(Y.encodeStateAsUpdate(source));
  for (let i = 1; i <= 1001; i++)
    store.rows.push({
      id: String(i),
      sequence: i,
      room: "abcdefgh",
      state: update,
    });
  const persistence = new RoomPersistence(
    "abcdefgh",
    loaded,
    store.client,
    () => {},
  );
  try {
    await persistence.ready;
    await persistence.pull();
  } finally {
    await persistence.destroy();
    loaded.destroy();
    source.destroy();
  }
});

test("append RPC rejects outsiders, is idempotent, and exposes read-only histories", async () => {
  const db = await database();
  try {
    await identity(db, owner);
    await db.query(
      "select public.create_room('abcdefgh', 'Notes', 'password123')",
    );
    await db.exec("set role authenticated");
    const id = crypto.randomUUID();
    await db.query("select public.append_room_update($1, 'abcdefgh', 'AAA=')", [
      id,
    ]);
    await db.query("select public.append_room_update($1, 'abcdefgh', 'AAA=')", [
      id,
    ]);
    assert.equal(
      (await db.query("select * from public.yjs_updates")).rows.length,
      1,
    );
    await assert.rejects(
      db.query(
        "insert into public.yjs_updates(id, room, state) values ($1, 'abcdefgh', 'AAA=')",
        [crypto.randomUUID()],
      ),
      /permission denied/,
    );
    await identity(db, outsider);
    assert.equal(
      (await db.query("select * from public.yjs_updates")).rows.length,
      0,
    );
    await assert.rejects(
      db.query("select public.append_room_update($1, 'abcdefgh', 'AAA=')", [
        crypto.randomUUID(),
      ]),
      /not a member/,
    );
  } finally {
    await db.close();
  }
});
