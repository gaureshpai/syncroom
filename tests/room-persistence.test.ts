import assert from "node:assert/strict";
import { test } from "node:test";
import type { SupabaseClient } from "@supabase/supabase-js";
import * as Y from "yjs";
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
  let readFail = false;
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
            error: readFail ? { message: "read unavailable" } : null,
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
    setReadFail(value: boolean) {
      readFail = value;
    },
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
    await persistence.pull();
    assert.equal(states.at(-1), "error");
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

test("healthy polls retain acknowledged saves and recover read errors", async () => {
  const store = memoryStore();
  const doc = new Y.Doc();
  const states: string[] = [];
  const persistence = new RoomPersistence(
    "abcdefgh",
    doc,
    store.client,
    (state) => states.push(state),
    60000,
  );
  try {
    await persistence.ready;
    assert.equal(states.at(-1), "ready");
    doc.getText("document").insert(0, "acknowledged");
    await persistence.flush();
    assert.equal(states.at(-1), "saved");
    await persistence.pull();
    assert.equal(states.at(-1), "saved");
    assert.equal(store.rows.length, 1);
    store.setReadFail(true);
    await persistence.pull();
    assert.equal(states.at(-1), "error");
    store.setReadFail(false);
    await persistence.pull();
    assert.equal(states.at(-1), "saved");
    doc.getText("document").insert(12, " pending");
    await persistence.pull();
    assert.equal(states.at(-1), "saving");
    await persistence.flush();
    assert.equal(states.at(-1), "saved");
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

test("a successful persistence poll recovers from a transient read failure", async () => {
  const store = memoryStore(),
    doc = new Y.Doc(),
    states: string[] = [];
  const persistence = new RoomPersistence("abcdefgh", doc, store.client, (s) =>
    states.push(s),
  );
  try {
    await persistence.ready;
    store.setReadFail(true);
    await persistence.pull();
    assert.equal(states.at(-1), "error");
    store.setReadFail(false);
    await persistence.pull();
    assert.equal(states.at(-1), "ready");
  } finally {
    await persistence.destroy();
    doc.destroy();
  }
});
test("early pulls share hydration and replay updates use the provider remote origin", async () => {
  const source = new Y.Doc(),
    doc = new Y.Doc(),
    store = memoryStore();
  source.getText("document").insert(0, "persisted");
  store.rows.push({
    id: "1",
    sequence: 1,
    room: "abcdefgh",
    state: encodeUpdate(Y.encodeStateAsUpdate(source)),
  });
  let release: () => void = () => {},
    loads = 0;
  const gate = new Promise<void>((resolve) => {
    release = resolve;
  });
  const from = store.client.from.bind(store.client);
  const client = {
    ...store.client,
    from(table: string) {
      const builder = from(table);
      if (table === "yjs_documents")
        (
          builder as unknown as { maybeSingle: () => Promise<unknown> }
        ).maybeSingle = async () => {
          loads++;
          await gate;
          return { data: null, error: null };
        };
      return builder;
    },
  } as unknown as SupabaseClient;
  const states: string[] = [],
    origins: unknown[] = [];
  doc.on("update", (_update, origin) => origins.push(origin));
  const persistence = new RoomPersistence("abcdefgh", doc, client, (s) =>
    states.push(s),
  );
  try {
    const pull = persistence.pull();
    release();
    await Promise.all([persistence.ready, pull]);
    assert.equal(loads, 1);
    assert.equal(states.includes("error"), false);
    assert.equal(doc.getText("document").toString(), "persisted");
    assert.deepEqual(origins, ["remote"]);
    assert.equal(persistence.hasPendingWrites, false);
  } finally {
    await persistence.destroy();
    doc.destroy();
    source.destroy();
  }
});

test("an acknowledged append whose response is lost retries the same id without losing later edits", async () => {
  const store = memoryStore(),
    doc = new Y.Doc(),
    replay = new Y.Doc();
  const rpc = store.client.rpc.bind(store.client);
  const ids: string[] = [];
  let ambiguous = true;
  const client = {
    ...store.client,
    rpc: async (
      name: string,
      args: { p_id: string; p_room: string; p_state: string },
    ) => {
      ids.push(args.p_id);
      const result = await rpc(name, args);
      if (ambiguous) {
        ambiguous = false;
        return { error: { code: "network" } };
      }
      return result;
    },
  } as unknown as SupabaseClient;
  const persistence = new RoomPersistence(
    "abcdefgh",
    doc,
    client,
    () => {},
    60000,
  );
  try {
    await persistence.ready;
    doc.getText("document").insert(0, "first");
    await persistence.flush();
    assert.equal(persistence.hasPendingWrites, true);
    doc.getText("document").insert(5, " second");
    await persistence.flush();
    await persistence.flush();
    assert.equal(ids[0], ids[1]);
    assert.notEqual(ids[1], ids[2]);
    assert.equal(store.rows.length, 2);
    for (const row of store.rows)
      Y.applyUpdate(replay, decodeUpdate(row.state));
    assert.equal(replay.getText("document").toString(), "first second");
    assert.equal(persistence.hasPendingWrites, false);
  } finally {
    await persistence.destroy();
    doc.destroy();
    replay.destroy();
  }
});

test("flush waits for the active request and drains edits made during that request", async () => {
  const store = memoryStore(),
    doc = new Y.Doc(),
    replay = new Y.Doc();
  let release: () => void = () => {},
    calls = 0;
  const gate = new Promise<void>((resolve) => {
    release = resolve;
  });
  const rpc = store.client.rpc.bind(store.client);
  const client = {
    ...store.client,
    rpc: async (
      name: string,
      args: { p_id: string; p_room: string; p_state: string },
    ) => {
      if (++calls === 1) await gate;
      return rpc(name, args);
    },
  } as unknown as SupabaseClient;
  const persistence = new RoomPersistence(
    "abcdefgh",
    doc,
    client,
    () => {},
    60000,
  );
  try {
    await persistence.ready;
    doc.getText("document").insert(0, "A");
    const first = persistence.flush();
    doc.getText("document").insert(1, "B");
    const final = persistence.flush();
    release();
    await Promise.all([first, final]);
    assert.equal(persistence.hasPendingWrites, false);
    assert.equal(store.rows.length, 2);
    for (const row of store.rows)
      Y.applyUpdate(replay, decodeUpdate(row.state));
    assert.equal(replay.getText("document").toString(), "AB");
  } finally {
    await persistence.destroy();
    doc.destroy();
    replay.destroy();
  }
});

test("failed hydration can retry without duplicating the already applied sequence window", async () => {
  const store = memoryStore(),
    doc = new Y.Doc(),
    source = new Y.Doc(),
    states: string[] = [];
  source.getText("document").insert(0, "existing");
  store.rows.push({
    id: "1",
    sequence: 1,
    room: "abcdefgh",
    state: encodeUpdate(Y.encodeStateAsUpdate(source)),
  });
  store.setReadFail(true);
  const persistence = new RoomPersistence("abcdefgh", doc, store.client, (s) =>
    states.push(s),
  );
  try {
    await persistence.ready;
    assert.equal(states.at(-1), "error");
    store.setReadFail(false);
    await Promise.all([persistence.pull(), persistence.pull()]);
    assert.equal(states.at(-1), "ready");
    assert.equal(doc.getText("document").toString(), "existing");
    assert.equal(persistence.hasPendingWrites, false);
  } finally {
    await persistence.destroy();
    doc.destroy();
    source.destroy();
  }
});

test("acknowledged peer edits include broadcast dependencies whose sender never persisted", async () => {
  const store = memoryStore(),
    sender = new Y.Doc(),
    peer = new Y.Doc(),
    reloaded = new Y.Doc();
  const persistence = new RoomPersistence(
    "abcdefgh",
    peer,
    store.client,
    () => {},
    60000,
  );
  try {
    await persistence.ready;
    sender.getText("document").insert(0, "Alice");
    // Alice broadcasts before its append succeeds, then disappears. Bob's edit
    // references Alice's structs, so persisting Bob's delta alone is unusable.
    Y.applyUpdate(peer, Y.encodeStateAsUpdate(sender), "remote");
    peer.getText("document").insert(5, " and Bob");
    await persistence.flush();
    assert.equal(persistence.hasPendingWrites, false);
    assert.equal(store.rows.length, 1);
    for (const row of store.rows)
      Y.applyUpdate(reloaded, decodeUpdate(row.state));
    assert.equal(reloaded.getText("document").toString(), "Alice and Bob");
    await persistence.pull();
    assert.equal(persistence.hasPendingWrites, false);
    await persistence.flush();
    assert.equal(
      store.rows.length,
      1,
      "durable replay must not feed back into writes",
    );
  } finally {
    await persistence.destroy();
    sender.destroy();
    peer.destroy();
    reloaded.destroy();
  }
});

test("broadcast-only changes persist while durable hydration produces no extra append", async () => {
  const store = memoryStore(),
    sender = new Y.Doc(),
    peer = new Y.Doc(),
    reloaded = new Y.Doc();
  sender.getText("document").insert(0, "Seed");
  store.rows.push({
    id: "seed",
    sequence: 1,
    room: "abcdefgh",
    state: encodeUpdate(Y.encodeStateAsUpdate(sender)),
  });
  const persistence = new RoomPersistence(
    "abcdefgh",
    peer,
    store.client,
    () => {},
    60000,
  );
  try {
    await persistence.ready;
    await persistence.flush();
    assert.equal(store.rows.length, 1);
    const vector = Y.encodeStateVector(sender);
    sender.getText("document").insert(4, " from vanished peer");
    Y.applyUpdate(peer, Y.encodeStateAsUpdate(sender, vector), "remote");
    assert.equal(persistence.hasPendingWrites, true);
    await persistence.flush();
    assert.equal(store.rows.length, 2);
    for (const row of store.rows)
      Y.applyUpdate(reloaded, decodeUpdate(row.state));
    assert.equal(
      reloaded.getText("document").toString(),
      "Seed from vanished peer",
    );
    await persistence.pull();
    await persistence.flush();
    assert.equal(store.rows.length, 2);
  } finally {
    await persistence.destroy();
    sender.destroy();
    peer.destroy();
    reloaded.destroy();
  }
});

test("out-of-order broadcast resolved during durable replay remains a dependency of saved edits", async () => {
  const store = memoryStore(),
    sender = new Y.Doc(),
    peer = new Y.Doc(),
    reloaded = new Y.Doc();
  sender.getText("document").insert(0, "Seed");
  const seed = Y.encodeStateAsUpdate(sender);
  const vector = Y.encodeStateVector(sender);
  sender.getText("document").insert(4, " Alice");
  const remote = Y.encodeStateAsUpdate(sender, vector);
  const persistence = new RoomPersistence(
    "abcdefgh",
    peer,
    store.client,
    () => {},
    60000,
  );
  try {
    await persistence.ready;
    Y.applyUpdate(peer, remote, "remote");
    assert.equal(peer.getText("document").toString(), "");
    store.rows.push({
      id: "seed",
      sequence: 1,
      room: "abcdefgh",
      state: encodeUpdate(seed),
    });
    await persistence.pull();
    assert.equal(peer.getText("document").toString(), "Seed Alice");
    peer.getText("document").insert(10, " Bob");
    await persistence.flush();
    for (const row of store.rows)
      Y.applyUpdate(reloaded, decodeUpdate(row.state));
    assert.equal(reloaded.getText("document").toString(), "Seed Alice Bob");
  } finally {
    await persistence.destroy();
    sender.destroy();
    peer.destroy();
    reloaded.destroy();
  }
});
