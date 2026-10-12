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

function makePersistence(
  room: string,
  doc: Y.Doc,
  client: SupabaseClient,
  onState: ConstructorParameters<typeof RoomPersistence>[3],
  delay = 1000,
  readiness: ConstructorParameters<typeof RoomPersistence>[5] = async () => ({
    error: null,
  }),
) {
  return new RoomPersistence(
    room,
    doc,
    client,
    onState,
    (update) => client.rpc("append_room_update", update),
    readiness,
    delay,
  );
}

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

test("bootstrap-only writes stay durable without an unload warning, while accepted edits remain guarded", async () => {
  const store = memoryStore();
  const doc = new Y.Doc();
  const peer = new Y.Doc();
  const persistence = makePersistence(
    "abcdefgh",
    doc,
    store.client,
    () => {},
    60000,
  );
  try {
    await persistence.ready;
    doc.transact(
      () => doc.getMap("metadata").set("title", "Bootstrap title"),
      "hydrate",
    );
    assert.equal(persistence.hasPendingWrites, true);
    assert.equal(persistence.hasPendingChanges, false);
    store.setFail(true);
    await persistence.flush();
    assert.equal(persistence.hasPendingWrites, true);
    assert.equal(persistence.hasPendingChanges, false);
    doc.getText("document").insert(0, "Accepted edit");
    assert.equal(persistence.hasPendingChanges, true);
    await persistence.flush();
    assert.equal(persistence.hasPendingChanges, true);
    store.setFail(false);
    await persistence.flush();
    assert.equal(persistence.hasPendingWrites, false);
    assert.equal(persistence.hasPendingChanges, false);
    doc.transact(
      () => doc.getMap("metadata").set("bootstrap", "Another default"),
      "hydrate",
    );
    assert.equal(persistence.hasPendingChanges, false);
    peer.getText("document").insert(0, "Peer edit");
    Y.applyUpdate(doc, Y.encodeStateAsUpdate(peer), "remote");
    assert.equal(persistence.hasPendingChanges, true);
    await persistence.flush();
    assert.equal(persistence.hasPendingChanges, false);
    const reloaded = new Y.Doc();
    for (const row of store.rows)
      Y.applyUpdate(reloaded, decodeUpdate(row.state));
    assert.equal(reloaded.getMap("metadata").get("title"), "Bootstrap title");
    assert.equal(
      reloaded.getText("document").toString(),
      doc.getText("document").toString(),
    );
    reloaded.destroy();
  } finally {
    await persistence.destroy();
    peer.destroy();
    doc.destroy();
  }
});

test("concurrent durable edits survive reload without overwriting each other", async () => {
  const store = memoryStore();
  const a = new Y.Doc(),
    b = new Y.Doc(),
    reloaded = new Y.Doc();
  const p1 = makePersistence("abcdefgh", a, store.client, () => {}, 60000);
  const p2 = makePersistence("abcdefgh", b, store.client, () => {}, 60000);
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
  const persistence = makePersistence(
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
  const persistence = makePersistence(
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
  const persistence = makePersistence(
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

test("trusted append is idempotent while browser keys remain read-only", async () => {
  const db = await database();
  try {
    await identity(db, owner);
    await db.query(
      "select public.create_room('abcdefgh', 'Notes', 'password123')",
    );
    const id = crypto.randomUUID();
    await db.exec("set role service_role");
    await db.query(
      "select public.append_room_update($1, 'abcdefgh', 'AAA=', $2)",
      [id, owner],
    );
    await db.query(
      "select public.append_room_update($1, 'abcdefgh', 'AAA=', $2)",
      [id, owner],
    );
    await db.exec("reset role; set role authenticated");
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
    await assert.rejects(
      db.query("select public.append_room_update($1, 'abcdefgh', 'AAA=', $2)", [
        crypto.randomUUID(),
        owner,
      ]),
      /permission denied/,
    );
    await identity(db, outsider);
    assert.equal(
      (await db.query("select * from public.yjs_updates")).rows.length,
      0,
    );
    await db.exec("reset role; set role service_role");
    await assert.rejects(
      db.query("select public.append_room_update($1, 'abcdefgh', 'AAA=', $2)", [
        crypto.randomUUID(),
        outsider,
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
  const persistence = makePersistence("abcdefgh", doc, store.client, (s) =>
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
  const persistence = makePersistence("abcdefgh", doc, client, (s) =>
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
  const persistence = makePersistence("abcdefgh", doc, client, () => {}, 60000);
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
  const persistence = makePersistence("abcdefgh", doc, client, () => {}, 60000);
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
  const persistence = makePersistence("abcdefgh", doc, store.client, (s) =>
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
  const persistence = makePersistence(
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
  const persistence = makePersistence(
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
  const persistence = makePersistence(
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

function cappedStore(rejectEmpty = false) {
  const store = memoryStore();
  const append = store.client.rpc.bind(store.client);
  const attemptedSizes: number[] = [];
  let emptyAttempts = 0;
  const client = {
    ...store.client,
    rpc: async (
      name: string,
      args: { p_id: string; p_room: string; p_state: string },
    ) => {
      attemptedSizes.push(args.p_state.length);
      const decoded = Y.decodeUpdate(decodeUpdate(args.p_state));
      if (!decoded.structs.length && !decoded.ds.clients.size) {
        emptyAttempts++;
        if (rejectEmpty)
          return {
            error: { code: "network", message: "No-op append unavailable" },
          };
      }
      if (args.p_state.length > 2 * 1024 * 1024)
        return { error: { code: "P0001", message: "Invalid update payload" } };
      return append(name, args);
    },
  } as unknown as SupabaseClient;
  return {
    ...store,
    client,
    attemptedSizes,
    get emptyAttempts() {
      return emptyAttempts;
    },
  };
}

test("rapid near-limit replacements persist under the strict append payload cap", async () => {
  const store = cappedStore(),
    doc = new Y.Doc(),
    reloaded = new Y.Doc();
  const persistence = makePersistence(
    "abcdefgh",
    doc,
    store.client,
    () => {},
    60000,
  );
  let latest = "";
  try {
    await persistence.ready;
    const text = doc.getText("document");
    for (let i = 0; i < 9; i++) {
      latest = String(i).repeat(250 * 1024);
      doc.transact(() => {
        text.delete(0, text.length);
        text.insert(0, latest);
      });
    }
    await persistence.flush();
    assert.equal(persistence.hasPendingWrites, false);
    assert.ok(store.rows.length > 0);
    assert.ok(store.attemptedSizes.every((size) => size <= 2 * 1024 * 1024));
    for (const row of store.rows)
      Y.applyUpdate(reloaded, decodeUpdate(row.state));
    assert.equal(reloaded.getText("document").toString(), latest);
  } finally {
    await persistence.destroy();
    doc.destroy();
    reloaded.destroy();
  }
});

test("large concurrent peer state persists as bounded appends and reloads exactly", async () => {
  const store = cappedStore(),
    doc = new Y.Doc(),
    reloaded = new Y.Doc();
  const senders = Array.from({ length: 9 }, () => new Y.Doc());
  const persistence = makePersistence(
    "abcdefgh",
    doc,
    store.client,
    () => {},
    60000,
  );
  try {
    await persistence.ready;
    for (let i = 0; i < senders.length; i++) {
      senders[i].getText("document").insert(0, String(i).repeat(250 * 1024));
      Y.applyUpdate(doc, Y.encodeStateAsUpdate(senders[i]), "remote");
    }
    const expected = doc.getText("document").toString();
    assert.ok(
      encodeUpdate(Y.encodeStateAsUpdate(doc)).length > 2 * 1024 * 1024,
    );
    // Each peer contributed a valid bounded update, even though their merged
    // concurrent state exceeds the append cap. All must eventually acknowledge.
    for (
      let attempt = 0;
      persistence.hasPendingWrites && attempt < 16;
      attempt++
    )
      await persistence.flush();
    assert.equal(persistence.hasPendingWrites, false);
    assert.ok(store.rows.length >= 2);
    assert.ok(store.attemptedSizes.every((size) => size <= 2 * 1024 * 1024));
    for (const row of store.rows)
      Y.applyUpdate(reloaded, decodeUpdate(row.state));
    assert.equal(reloaded.getText("document").toString(), expected);
  } finally {
    await persistence.destroy();
    doc.destroy();
    reloaded.destroy();
    for (const sender of senders) sender.destroy();
  }
});

test("destroy drains later edits after an initial failed append retries successfully", async () => {
  const store = memoryStore(),
    doc = new Y.Doc(),
    reloaded = new Y.Doc();
  const persistence = makePersistence(
    "abcdefgh",
    doc,
    store.client,
    () => {},
    60000,
  );
  try {
    await persistence.ready;
    store.setFail(true);
    doc.getText("document").insert(0, "first");
    await persistence.flush();
    doc.getText("document").insert(5, " second");
    store.setFail(false);
    await persistence.destroy();
    assert.equal(persistence.hasPendingWrites, false);
    assert.equal(store.rows.length, 2);
    for (const row of store.rows)
      Y.applyUpdate(reloaded, decodeUpdate(row.state));
    assert.equal(reloaded.getText("document").toString(), "first second");
  } finally {
    await persistence.destroy();
    doc.destroy();
    reloaded.destroy();
  }
});

test("one oversized aggregate broadcast partitions clients into bounded durable appends", async () => {
  const store = cappedStore(),
    doc = new Y.Doc(),
    reloaded = new Y.Doc();
  const senders = Array.from({ length: 9 }, () => new Y.Doc());
  const persistence = makePersistence(
    "abcdefgh",
    doc,
    store.client,
    () => {},
    60000,
  );
  try {
    await persistence.ready;
    const updates = senders.map((sender, i) => {
      sender.getText("document").insert(0, String(i).repeat(250 * 1024));
      return Y.encodeStateAsUpdate(sender);
    });
    const aggregate = Y.mergeUpdates(updates);
    assert.ok(encodeUpdate(aggregate).length > 2 * 1024 * 1024);
    Y.applyUpdate(doc, aggregate, "remote");
    const expected = doc.getText("document").toString();
    await persistence.flush();
    assert.equal(persistence.hasPendingWrites, false);
    assert.ok(store.rows.length >= 2);
    assert.ok(store.attemptedSizes.every((size) => size <= 2 * 1024 * 1024));
    for (const row of store.rows)
      Y.applyUpdate(reloaded, decodeUpdate(row.state));
    assert.equal(reloaded.getText("document").toString(), expected);
  } finally {
    await persistence.destroy();
    doc.destroy();
    reloaded.destroy();
    for (const sender of senders) sender.destroy();
  }
});

test("bounded client partitions acknowledge unresolved dependencies without losing or reappending them", async () => {
  const store = cappedStore(),
    doc = new Y.Doc(),
    reloaded = new Y.Doc();
  const senders = Array.from({ length: 9 }, () => new Y.Doc());
  const persistence = makePersistence(
    "abcdefgh",
    doc,
    store.client,
    () => {},
    60000,
  );
  try {
    await persistence.ready;
    senders.forEach((sender, i) => {
      sender.clientID = i + 1;
    });
    senders[1].clientID = 900;
    senders[0].getText("document").insert(0, "A".repeat(250 * 1024));
    const predecessor = Y.encodeStateAsUpdate(senders[0]);
    Y.applyUpdate(senders[1], predecessor);
    const predecessorVector = Y.encodeStateVector(senders[1]);
    senders[1].getText("document").insert(250 * 1024, "B".repeat(250 * 1024));
    const dependent = Y.encodeStateAsUpdate(senders[1], predecessorVector);
    const updates = [predecessor, dependent];
    for (let i = 2; i < senders.length; i++) {
      senders[i].getText("document").insert(0, String(i).repeat(250 * 1024));
      updates.push(Y.encodeStateAsUpdate(senders[i]));
    }
    Y.applyUpdate(doc, Y.mergeUpdates(updates), "remote");
    const expected = doc.getText("document").toString();
    await persistence.flush();
    assert.equal(persistence.hasPendingWrites, false);
    assert.ok(store.rows.length >= 2);
    assert.ok(store.attemptedSizes.every((size) => size <= 2 * 1024 * 1024));
    // Partitioning visits client 900 before predecessor client 1. Its successful
    // append is durable even though the mirror cannot yet integrate its structs.
    const first = decodeUpdate(store.rows[0].state);
    assert.ok(
      Y.decodeUpdate(first).structs.some((struct) => struct.id.client === 900),
    );
    Y.applyUpdate(reloaded, first);
    assert.equal(reloaded.getText("document").toString().includes("B"), false);
    for (const row of store.rows.slice(1))
      Y.applyUpdate(reloaded, decodeUpdate(row.state));
    assert.equal(reloaded.getText("document").toString(), expected);
    const count = store.rows.length;
    await persistence.flush();
    await persistence.pull();
    await persistence.flush();
    assert.equal(store.rows.length, count);
  } finally {
    await persistence.destroy();
    doc.destroy();
    reloaded.destroy();
    for (const sender of senders) sender.destroy();
  }
});

test("fully acknowledged oversized aggregate requires no final no-op RPC to permit signout", async () => {
  const store = cappedStore(true),
    doc = new Y.Doc(),
    reloaded = new Y.Doc();
  const senders = Array.from({ length: 9 }, () => new Y.Doc());
  const persistence = makePersistence(
    "abcdefgh",
    doc,
    store.client,
    () => {},
    60000,
  );
  try {
    await persistence.ready;
    const aggregate = Y.mergeUpdates(
      senders.map((sender, i) => {
        sender.getText("document").insert(0, String(i).repeat(250 * 1024));
        return Y.encodeStateAsUpdate(sender);
      }),
    );
    Y.applyUpdate(doc, aggregate, "remote");
    const expected = doc.getText("document").toString();
    await persistence.flush();
    for (const row of store.rows)
      Y.applyUpdate(reloaded, decodeUpdate(row.state));
    assert.equal(
      reloaded.getText("document").toString(),
      expected,
      "all actual content is already durable",
    );
    assert.equal(
      store.emptyAttempts,
      0,
      "no redundant RPC should be required after content acknowledgements",
    );
    assert.equal(
      persistence.hasPendingWrites,
      false,
      "signout must not depend on an unnecessary no-op append",
    );
  } finally {
    await persistence.destroy();
    doc.destroy();
    reloaded.destroy();
    for (const sender of senders) sender.destroy();
  }
});

test("duplicate already durable broadcast does not require an empty append", async () => {
  const store = cappedStore(true),
    doc = new Y.Doc(),
    source = new Y.Doc();
  source.getText("document").insert(0, "durable");
  const update = Y.encodeStateAsUpdate(source);
  store.rows.push({
    id: "seed",
    sequence: 1,
    room: "abcdefgh",
    state: encodeUpdate(update),
  });
  const persistence = makePersistence(
    "abcdefgh",
    doc,
    store.client,
    () => {},
    60000,
  );
  try {
    await persistence.ready;
    Y.applyUpdate(doc, update, "remote");
    await persistence.flush();
    assert.equal(persistence.hasPendingWrites, false);
    assert.equal(store.attemptedSizes.length, 0);
    assert.equal(store.emptyAttempts, 0);
    assert.equal(store.rows.length, 1);
  } finally {
    await persistence.destroy();
    doc.destroy();
    source.destroy();
  }
});

test("a pending broadcast acknowledged by another peer before flush needs no empty RPC", async () => {
  const store = cappedStore(true),
    doc = new Y.Doc(),
    source = new Y.Doc();
  const persistence = makePersistence(
    "abcdefgh",
    doc,
    store.client,
    () => {},
    60000,
  );
  try {
    await persistence.ready;
    source.getText("document").insert(0, "peer saved first");
    const update = Y.encodeStateAsUpdate(source);
    Y.applyUpdate(doc, update, "remote");
    assert.equal(persistence.hasPendingWrites, true);
    // Another peer appends the same broadcast while our debounce is pending.
    store.rows.push({
      id: "other-peer",
      sequence: 1,
      room: "abcdefgh",
      state: encodeUpdate(update),
    });
    await persistence.pull();
    await persistence.flush();
    assert.equal(store.emptyAttempts, 0);
    assert.equal(persistence.hasPendingWrites, false);
    assert.equal(store.rows.length, 1);
  } finally {
    await persistence.destroy();
    doc.destroy();
    source.destroy();
  }
});

test("oversized unresolved broadcast persists bounded client suffixes before predecessors arrive", async () => {
  const store = cappedStore(true),
    doc = new Y.Doc(),
    reloaded = new Y.Doc();
  const senders = Array.from({ length: 9 }, () => new Y.Doc());
  const persistence = makePersistence(
    "abcdefgh",
    doc,
    store.client,
    () => {},
    60000,
  );
  try {
    await persistence.ready;
    const predecessors: Uint8Array[] = [],
      suffixes: Uint8Array[] = [];
    for (let i = 0; i < senders.length; i++) {
      const sender = senders[i];
      sender.getText("document").insert(0, `seed${i}:`);
      predecessors.push(Y.encodeStateAsUpdate(sender));
      const vector = Y.encodeStateVector(sender);
      sender
        .getText("document")
        .insert(
          sender.getText("document").length,
          String(i).repeat(250 * 1024),
        );
      suffixes.push(Y.encodeStateAsUpdate(sender, vector));
    }
    const aggregate = Y.mergeUpdates(suffixes);
    assert.ok(encodeUpdate(aggregate).length > 2 * 1024 * 1024);
    Y.applyUpdate(doc, aggregate, "remote");
    assert.equal(doc.getText("document").toString(), "");
    await persistence.flush();
    assert.equal(persistence.hasPendingWrites, false);
    assert.ok(
      store.rows.length >= 2,
      "unresolved but received structs must be durably appended",
    );
    assert.ok(store.attemptedSizes.every((size) => size <= 2 * 1024 * 1024));
    const savedSuffixCount = store.rows.length;
    doc.getText("document").insert(0, " unrelated");
    await persistence.flush();
    assert.equal(persistence.hasPendingWrites, false);
    const unrelatedRows = store.rows.slice(savedSuffixCount);
    assert.equal(
      unrelatedRows.length,
      1,
      "a tiny local edit must not reappend acknowledged unresolved peer suffixes",
    );
    assert.ok(
      unrelatedRows.reduce((bytes, row) => bytes + row.state.length, 0) < 1024,
    );
    for (const row of unrelatedRows) {
      const decoded = Y.decodeUpdate(decodeUpdate(row.state));
      assert.ok(
        decoded.structs.every((struct) => struct.id.client === doc.clientID),
      );
    }
    for (const predecessor of predecessors)
      Y.applyUpdate(doc, predecessor, "remote");
    const expected = doc.getText("document").toString();
    assert.ok(expected.length > 2 * 1024 * 1024);
    await persistence.flush();
    assert.equal(persistence.hasPendingWrites, false);
    for (const row of store.rows)
      Y.applyUpdate(reloaded, decodeUpdate(row.state));
    assert.equal(reloaded.getText("document").toString(), expected);
    const count = store.rows.length;
    await persistence.pull();
    await persistence.flush();
    assert.equal(store.rows.length, count);
    assert.equal(store.emptyAttempts, 0);
  } finally {
    await persistence.destroy();
    doc.destroy();
    reloaded.destroy();
    for (const sender of senders) sender.destroy();
  }
});

test("deletion-only broadcast persists before its missing insertion arrives", async () => {
  const store = cappedStore(true),
    source = new Y.Doc(),
    doc = new Y.Doc(),
    reloaded = new Y.Doc();
  const persistence = makePersistence(
    "abcdefgh",
    doc,
    store.client,
    () => {},
    60000,
  );
  try {
    await persistence.ready;
    source.getText("document").insert(0, "abc");
    const insertion = Y.encodeStateAsUpdate(source);
    const vector = Y.encodeStateVector(source);
    source.getText("document").delete(0, 3);
    const deletion = Y.encodeStateAsUpdate(source, vector);
    const decoded = Y.decodeUpdate(deletion);
    assert.equal(decoded.structs.length, 0);
    assert.ok(decoded.ds.clients.size > 0);
    Y.applyUpdate(doc, deletion, "remote");
    await persistence.flush();
    assert.equal(persistence.hasPendingWrites, false);
    assert.equal(
      store.rows.length,
      1,
      "received deletion must be durable before insertion exists locally",
    );
    const deletionRow = decodeUpdate(store.rows[0].state);
    assert.equal(Y.decodeUpdate(deletionRow).structs.length, 0);
    assert.ok(Y.decodeUpdate(deletionRow).ds.clients.size > 0);
    // A fresh client learns the deletion from storage before a late insertion
    // broadcast. It must never restore content that was already deleted.
    Y.applyUpdate(reloaded, deletionRow);
    Y.applyUpdate(reloaded, insertion, "remote");
    assert.equal(reloaded.getText("document").toString(), "");
    Y.applyUpdate(doc, insertion, "remote");
    await persistence.flush();
    assert.equal(persistence.hasPendingWrites, false);
    const fresh = new Y.Doc();
    try {
      for (const row of store.rows)
        Y.applyUpdate(fresh, decodeUpdate(row.state));
      assert.equal(fresh.getText("document").toString(), "");
    } finally {
      fresh.destroy();
    }
    assert.equal(store.emptyAttempts, 0);
  } finally {
    await persistence.destroy();
    source.destroy();
    doc.destroy();
    reloaded.destroy();
  }
});

test("near-limit deletion sets and individually bounded structs persist in separate appends", async () => {
  const store = cappedStore(true),
    source = new Y.Doc(),
    doc = new Y.Doc(),
    reloaded = new Y.Doc();
  const persistence = makePersistence(
    "abcdefgh",
    doc,
    store.client,
    () => {},
    60000,
  );
  try {
    await persistence.ready;
    const deletionClient = 424242,
      ranges = 240000;
    const encoder = new Y.UpdateEncoderV1();
    encoder.writeLen(0); // no struct clients
    encoder.writeLen(1); // one deletion client
    encoder.resetDsCurVal();
    encoder.writeClient(deletionClient);
    encoder.writeLen(ranges);
    for (let i = 0; i < ranges; i++) {
      encoder.writeDsClock(2 ** 31 + i * 2);
      encoder.writeDsLen(1);
    }
    const deletion = encoder.toUint8Array();
    assert.ok(encodeUpdate(deletion).length < 2 * 1024 * 1024);
    source.getText("document").insert(0, "seed:");
    const predecessor = Y.encodeStateAsUpdate(source);
    const predecessorVector = Y.encodeStateVector(source);
    source.getText("document").insert(5, "T".repeat(250 * 1024));
    const insertion = Y.encodeStateAsUpdate(source, predecessorVector);
    assert.ok(encodeUpdate(insertion).length < 2 * 1024 * 1024);
    const combined = Y.mergeUpdates([deletion, insertion]);
    assert.ok(encodeUpdate(combined).length > 2 * 1024 * 1024);
    Y.applyUpdate(doc, combined, "remote");
    assert.equal(doc.getText("document").toString(), "");
    await persistence.flush();
    assert.equal(persistence.hasPendingWrites, false);
    assert.ok(store.rows.length >= 2);
    assert.ok(store.attemptedSizes.every((size) => size <= 2 * 1024 * 1024));
    Y.applyUpdate(doc, predecessor, "remote");
    await persistence.flush();
    assert.equal(persistence.hasPendingWrites, false);
    for (const row of store.rows)
      Y.applyUpdate(reloaded, decodeUpdate(row.state));
    assert.equal(
      reloaded.getText("document").toString(),
      source.getText("document").toString(),
    );
    const durable = Y.decodeUpdate(
      Y.mergeUpdates(store.rows.map((row) => decodeUpdate(row.state))),
    );
    assert.equal(durable.ds.clients.get(deletionClient)?.length, ranges);
    const pending = Y.decodeUpdate(Y.encodeStateAsUpdate(reloaded));
    assert.equal(pending.ds.clients.get(deletionClient)?.length, ranges);
    const beforeTinyDelete = store.rows.length;
    doc.getText("document").delete(0, 1);
    await persistence.flush();
    const tinyRows = store.rows.slice(beforeTinyDelete);
    assert.equal(tinyRows.length, 1);
    assert.ok(
      tinyRows[0].state.length < 1024,
      "a tiny new deletion must not resend the stored near-limit deletion set",
    );
    assert.equal(
      Y.decodeUpdate(decodeUpdate(tinyRows[0].state)).ds.clients.has(
        deletionClient,
      ),
      false,
    );
    for (const row of tinyRows)
      Y.applyUpdate(reloaded, decodeUpdate(row.state));
    assert.equal(
      reloaded.getText("document").toString(),
      doc.getText("document").toString(),
    );
    assert.equal(store.emptyAttempts, 0);
  } finally {
    await persistence.destroy();
    source.destroy();
    doc.destroy();
    reloaded.destroy();
  }
});

test("partially overlapping deletion ranges append only unknown intervals and reload exactly", async () => {
  const store = cappedStore(true),
    source = new Y.Doc(),
    doc = new Y.Doc(),
    reloaded = new Y.Doc();
  const persistence = makePersistence(
    "abcdefgh",
    doc,
    store.client,
    () => {},
    60000,
  );
  const deletion = (ranges: { clock: number; len: number }[]) => {
    const encoder = new Y.UpdateEncoderV1();
    encoder.writeLen(0);
    encoder.writeLen(1);
    encoder.resetDsCurVal();
    encoder.writeClient(source.clientID);
    encoder.writeLen(ranges.length);
    for (const range of ranges) {
      encoder.writeDsClock(range.clock);
      encoder.writeDsLen(range.len);
    }
    return encoder.toUint8Array();
  };
  try {
    await persistence.ready;
    source.getText("document").insert(0, "abcdefghij");
    Y.applyUpdate(
      doc,
      Y.mergeUpdates([
        Y.encodeStateAsUpdate(source),
        deletion([
          { clock: 2, len: 2 },
          { clock: 6, len: 2 },
        ]),
      ]),
      "remote",
    );
    await persistence.flush();
    const count = store.rows.length;
    Y.applyUpdate(doc, deletion([{ clock: 1, len: 8 }]), "remote");
    await persistence.flush();
    assert.equal(persistence.hasPendingWrites, false);
    const delta = Y.decodeUpdate(
      Y.mergeUpdates(
        store.rows.slice(count).map((row) => decodeUpdate(row.state)),
      ),
    );
    assert.deepEqual(
      delta.ds.clients
        .get(source.clientID)
        ?.map((range) => ({ clock: range.clock, len: range.len })),
      [
        { clock: 1, len: 1 },
        { clock: 4, len: 2 },
        { clock: 8, len: 1 },
      ],
    );
    for (const row of store.rows)
      Y.applyUpdate(reloaded, decodeUpdate(row.state));
    assert.equal(reloaded.getText("document").toString(), "aj");
    assert.equal(doc.getText("document").toString(), "aj");
    assert.equal(store.emptyAttempts, 0);
  } finally {
    await persistence.destroy();
    source.destroy();
    doc.destroy();
    reloaded.destroy();
  }
});

test("queued and no-op updates do not claim database recovery", async () => {
  const store = memoryStore();
  const doc = new Y.Doc(),
    peer = new Y.Doc();
  const events: { state: string; recovered: boolean }[] = [];
  const persistence = makePersistence(
    "abcdefgh",
    doc,
    store.client,
    (state, recovered) => events.push({ state, recovered }),
    60000,
  );
  try {
    await persistence.ready;
    assert.equal(events.at(-1)?.recovered, true);
    peer.getText("document").insert(0, "peer");
    const update = Y.encodeStateAsUpdate(peer);
    // A real broadcast queues data that the following read acknowledges.
    Y.applyUpdate(doc, update, "remote");
    assert.deepEqual(events.at(-1), { state: "saving", recovered: false });
    store.rows.push({
      id: crypto.randomUUID(),
      sequence: 1,
      state: encodeUpdate(update),
      room: "abcdefgh",
    });
    await persistence.pull();
    store.setReadFail(true);
    await persistence.pull();
    assert.deepEqual(events.at(-1), { state: "error", recovered: false });
    // A queued delta is now durable, but its no-op flush is not evidence
    // that the subsequent failed read service recovered.
    await persistence.flush();
    assert.equal(events.at(-1)?.recovered, false);
    assert.equal(store.rows.length, 1);
    store.setReadFail(false);
    await persistence.pull();
    assert.equal(events.at(-1)?.recovered, true);
    doc.getText("document").insert(4, "!");
    assert.equal(events.at(-1)?.recovered, false);
    await persistence.flush();
    assert.deepEqual(events.at(-1), { state: "saved", recovered: true });
  } finally {
    await persistence.destroy();
    doc.destroy();
    peer.destroy();
  }
});

test("successful reads cannot unlock editing before append readiness, and probes recover without writes", async () => {
  const store = memoryStore();
  const doc = new Y.Doc();
  let available = false;
  const events: { state: string; recovered: boolean }[] = [];
  const persistence = makePersistence(
    "abcdefgh",
    doc,
    store.client,
    (state, recovered) => events.push({ state, recovered }),
    60000,
    async () => ({ error: available ? null : new Error("append unavailable") }),
  );
  try {
    await persistence.ready;
    assert.deepEqual(events.at(-1), { state: "error", recovered: false });
    assert.equal(
      events.some((event) => event.state === "ready"),
      false,
    );
    assert.equal(store.rows.length, 0);
    available = true;
    await persistence.pull();
    assert.deepEqual(events.at(-1), { state: "ready", recovered: true });
    assert.equal(store.rows.length, 0);
    doc.getText("document").insert(0, "Verified write path");
    await persistence.flush();
    assert.deepEqual(events.at(-1), { state: "saved", recovered: true });
    available = false;
    await persistence.pull();
    assert.deepEqual(events.at(-1), { state: "error", recovered: false });
    available = true;
    await persistence.pull();
    assert.deepEqual(events.at(-1), { state: "saved", recovered: true });
    assert.equal(store.rows.length, 1);
  } finally {
    await persistence.destroy();
    doc.destroy();
  }
});
