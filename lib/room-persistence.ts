import type { SupabaseClient } from "@supabase/supabase-js";
import * as Y from "yjs";

const MAX_ENCODED_UPDATE_BYTES = 2 * 1024 * 1024;
function fitsAppend(update: Uint8Array) {
  return Math.ceil(update.byteLength / 3) * 4 <= MAX_ENCODED_UPDATE_BYTES;
}
type ClockRange = { clock: number; len: number };
function firstMissingClock(
  start: number,
  length: number,
  stored: readonly ClockRange[],
) {
  let clock = start;
  let low = 0;
  let high = stored.length;
  while (low < high) {
    const middle = Math.floor((low + high) / 2);
    const range = stored[middle];
    if (range.clock + range.len <= start) low = middle + 1;
    else high = middle;
  }
  for (let index = low; index < stored.length; index++) {
    const range = stored[index];
    if (range.clock > clock) break;
    clock = Math.max(clock, range.clock + range.len);
    if (clock >= start + length) return;
  }
  return clock;
}
function unknownDeletes(
  candidate: ReadonlyMap<number, readonly ClockRange[]>,
  stored: ReadonlyMap<number, readonly ClockRange[]>,
) {
  const unknown = new Map<number, ClockRange[]>();
  for (const [client, deletes] of candidate) {
    const known = stored.get(client) ?? [];
    const remaining: ClockRange[] = [];
    let index = 0;
    for (const range of deletes) {
      let clock = range.clock;
      const end = clock + range.len;
      while (
        index < known.length &&
        known[index].clock + known[index].len <= clock
      )
        index++;
      while (index < known.length && known[index].clock < end) {
        const acknowledged = known[index];
        if (acknowledged.clock > clock)
          remaining.push({ clock, len: acknowledged.clock - clock });
        clock = Math.max(clock, acknowledged.clock + acknowledged.len);
        if (clock >= end) break;
        index++;
      }
      if (clock < end) remaining.push({ clock, len: end - clock });
    }
    if (remaining.length) unknown.set(client, remaining);
  }
  return unknown;
}
function withDeletes(
  update: Uint8Array,
  deletes: ReadonlyMap<number, readonly ClockRange[]>,
) {
  const clients = new Map<
    number,
    ReturnType<typeof Y.decodeUpdate>["structs"]
  >();
  for (const struct of Y.decodeUpdate(update).structs) {
    const structs = clients.get(struct.id.client) ?? [];
    structs.push(struct);
    clients.set(struct.id.client, structs);
  }
  // V1 counts and clocks are varuints. Delegate struct content and references
  // to the pinned Yjs encoder, preserving decoded clock order and Skip gaps.
  const encoder = new Y.UpdateEncoderV1();
  encoder.writeLen(clients.size);
  for (const [client, structs] of clients) {
    encoder.writeLen(structs.length);
    encoder.writeClient(client);
    encoder.writeLen(structs[0].id.clock);
    for (const struct of structs) struct.write(encoder, 0);
  }
  encoder.writeLen(deletes.size);
  for (const [client, ranges] of [...deletes].sort((a, b) => b[0] - a[0])) {
    encoder.resetDsCurVal();
    encoder.writeLen(client);
    encoder.writeLen(ranges.length);
    for (const range of ranges) {
      encoder.writeDsClock(range.clock);
      encoder.writeDsLen(range.len);
    }
  }
  return encoder.toUint8Array();
}
function withoutDeletes(update: Uint8Array) {
  return withDeletes(update, new Map());
}

export type PersistenceState =
  | "loading"
  | "ready"
  | "saving"
  | "saved"
  | "error";
export type CheckRoomAppend = () => PromiseLike<{ error: unknown }>;
export type AppendRoomUpdate = (update: {
  p_id: string;
  p_room: string;
  p_state: string;
}) => PromiseLike<{ error: unknown }>;
export function encodeUpdate(update: Uint8Array) {
  const chunks: string[] = [];
  for (let offset = 0; offset < update.length; offset += 8192)
    chunks.push(String.fromCharCode(...update.subarray(offset, offset + 8192)));
  return btoa(chunks.join(""));
}
export function decodeUpdate(value: string) {
  return Uint8Array.from(atob(value), (character) => character.charCodeAt(0));
}

// Append immutable CRDT deltas. Concurrent writes never replace another
// browser's state. Polling repairs missed broadcasts and reconnect gaps.
export class RoomPersistence {
  private pending: Uint8Array[] = [];
  private dirty = false;
  // Defaults are still queued durably, but only accepted edits/broadcasts
  // warrant warning a user who closes the tab without making an edit.
  private acceptedChanges = false;
  private timer: ReturnType<typeof setTimeout> | undefined;
  private poll: ReturnType<typeof setInterval> | undefined;
  private writing: Promise<void> | undefined;
  private pulling: Promise<void> | undefined;
  private cursor = 0;
  private stopped = false;
  private loaded = false;
  private writeFailed = false;
  private acknowledged = false;
  private replayingDurable = false;
  private durableDoc = new Y.Doc();
  private retry: { id: string; state: string } | undefined;
  readonly ready: Promise<void>;

  constructor(
    private room: string,
    private doc: Y.Doc,
    private client: SupabaseClient,
    private onState: (
      state: PersistenceState,
      recoveryVerified: boolean,
    ) => void,
    private append: AppendRoomUpdate,
    private verifyAppend: CheckRoomAppend,
    private delay = 1000,
  ) {
    doc.on("update", this.onUpdate);
    doc.on("afterTransaction", this.onAfterTransaction);
    this.ready = this.load();
    this.poll = setInterval(() => {
      void this.pull();
    }, 10000);
  }

  private emit(state: PersistenceState, recoveryVerified = false) {
    if (!this.stopped) this.onState(state, recoveryVerified);
  }
  private onUpdate = (update: Uint8Array, origin: unknown) => {
    if (this.stopped || origin === this || this.replayingDurable) return;
    // A broadcast is not a durable acknowledgement. Persist received deltas
    // alongside local edits so their CRDT dependencies survive sender loss.
    this.pending.push(update);
    this.dirty = true;
    if (origin !== "hydrate") this.acceptedChanges = true;
    this.emit("saving");
    this.schedule();
  };
  private onAfterTransaction = (transaction: Y.Transaction) => {
    if (
      this.stopped ||
      transaction.origin === this ||
      this.replayingDurable ||
      transaction.deleteSet.clients.size ||
      transaction.afterState.size !== transaction.beforeState.size ||
      [...transaction.afterState].some(
        ([client, clock]) => clock !== transaction.beforeState.get(client),
      )
    )
      return;
    // An unresolved broadcast fires afterTransaction but no update event.
    // Preserve pending structs and deletes before their missing prefix arrives.
    const decoded = Y.decodeUpdate(Y.encodeStateAsUpdate(this.doc));
    if (
      !decoded.structs.some(
        (struct) =>
          struct.id.clock + struct.length >
          (transaction.afterState.get(struct.id.client) ?? 0),
      ) &&
      ![...decoded.ds.clients].some(([client, ranges]) =>
        ranges.some(
          (range) =>
            range.clock + range.len > (transaction.afterState.get(client) ?? 0),
        ),
      )
    )
      return;
    this.dirty = true;
    if (transaction.origin !== "hydrate") this.acceptedChanges = true;
    this.emit("saving");
    this.schedule();
  };
  private schedule() {
    if (this.timer) clearTimeout(this.timer);
    this.timer = setTimeout(() => {
      void this.flush();
    }, this.delay);
  }
  private applyDurable(update: Uint8Array) {
    Y.applyUpdate(this.durableDoc, update);
    this.replayingDurable = true;
    try {
      // Preserve the provider origin so database replay is not rebroadcast.
      Y.applyUpdate(this.doc, update, "remote");
    } finally {
      this.replayingDurable = false;
    }
  }
  private async load() {
    this.emit("loading");
    try {
      // Existing snapshots remain readable during migration. Never rewrite them.
      const { data, error } = await this.client
        .from("yjs_documents")
        .select("state")
        .eq("room", this.room)
        .maybeSingle();
      if (error) throw error;
      if (this.stopped) return;
      if (data?.state) this.applyDurable(decodeUpdate(data.state));
      await this.readUpdates();
      const readiness = await this.verifyAppend();
      if (readiness.error) throw readiness.error;
      if (this.stopped) return;
      this.loaded = true;
      this.emit("ready", true);
    } catch {
      this.emit("error");
    }
  }
  private async readUpdates() {
    while (!this.stopped) {
      const { data, error } = await this.client
        .from("yjs_updates")
        .select("sequence,state")
        .eq("room", this.room)
        .gt("sequence", this.cursor)
        .order("sequence")
        .limit(500);
      if (error) throw error;
      if (this.stopped) return;
      for (const row of data ?? []) {
        if (!Number.isSafeInteger(row.sequence) || row.sequence <= this.cursor)
          throw new Error("Invalid update sequence");
        this.applyDurable(decodeUpdate(row.state));
        this.cursor = row.sequence;
      }
      if ((data?.length ?? 0) < 500) return;
    }
  }
  async pull() {
    if (this.stopped) return;
    if (this.pulling) return this.pulling;
    this.pulling = (async () => {
      if (!this.loaded) {
        await this.ready;
        if (!this.loaded && !this.stopped) await this.load();
        return;
      }
      try {
        await this.readUpdates();
        const readiness = await this.verifyAppend();
        if (readiness.error) throw readiness.error;
        this.emit(
          this.writeFailed
            ? "error"
            : this.hasPendingWrites
              ? "saving"
              : this.acknowledged
                ? "saved"
                : "ready",
          true,
        );
      } catch {
        this.emit("error");
      }
    })();
    try {
      await this.pulling;
    } finally {
      this.pulling = undefined;
    }
  }
  get hasPendingWrites() {
    return Boolean(
      this.dirty || this.pending.length || this.retry || this.writing,
    );
  }
  get hasPendingChanges() {
    return this.acceptedChanges && this.hasPendingWrites;
  }

  private nextBatch(): { id: string; state: string } | undefined {
    // Include acknowledged structs that still await CRDT dependencies. They
    // are already stored even if the mirror cannot integrate them yet.
    const durableState = Y.encodeStateAsUpdate(this.durableDoc);
    const durableVector = Y.encodeStateVectorFromUpdate(durableState);
    let update = Y.diffUpdate(
      Y.mergeUpdates([
        ...this.pending,
        ...(this.dirty ? [Y.encodeStateAsUpdate(this.doc, durableVector)] : []),
      ]),
      durableVector,
    );
    // State vectors cannot acknowledge noncontiguous suffixes. Inspect stored
    // ranges explicitly so unrelated edits do not resend those client shards.
    const stored = Y.decodeUpdate(durableState);
    const ranges = new Map<number, ClockRange[]>();
    for (const struct of stored.structs) {
      if (struct instanceof Y.Skip) continue;
      const clientRanges = ranges.get(struct.id.client) ?? [];
      clientRanges.push({ clock: struct.id.clock, len: struct.length });
      ranges.set(struct.id.client, clientRanges);
    }
    const decoded = Y.decodeUpdate(update);
    const filter = Y.decodeStateVector(durableVector);
    const missing = new Map<number, number>();
    for (const struct of decoded.structs) {
      if (struct instanceof Y.Skip) continue;
      const client = struct.id.client;
      filter.set(
        client,
        Math.max(filter.get(client) ?? 0, struct.id.clock + struct.length),
      );
      const first = firstMissingClock(
        struct.id.clock,
        struct.length,
        ranges.get(client) ?? [],
      );
      if (first !== undefined)
        missing.set(client, Math.min(missing.get(client) ?? first, first));
    }
    const remainingDeletes = unknownDeletes(
      decoded.ds.clients,
      stored.ds.clients,
    );
    const newDeletes = remainingDeletes.size > 0;
    if (!missing.size && !newDeletes) {
      this.pending = [];
      this.dirty = false;
      return;
    }
    for (const [client, clock] of missing) filter.set(client, clock);
    const acknowledgedVector = Y.encodeStateVector(filter);
    update = Y.diffUpdate(update, acknowledgedVector);
    update = withDeletes(update, remainingDeletes);
    if (fitsAppend(update)) {
      this.pending = [];
      this.dirty = false;
      const decoded = Y.decodeUpdate(update);
      // A poll may acknowledge the same broadcast before our debounce flush.
      // No-op RPC failures must not turn already durable state into a retry.
      if (!decoded.structs.length && !decoded.ds.clients.size) return;
      return { id: crypto.randomUUID(), state: encodeUpdate(update) };
    }
    // Keep each RPC below the SQL limit. Remaining state stays dirty until a
    // final complete diff is acknowledged, including implicit dependencies.
    let selected: Uint8Array | undefined;
    let count = 0;
    for (const pending of this.pending) {
      const rawDelta = Y.diffUpdate(pending, acknowledgedVector);
      const delta = withDeletes(
        rawDelta,
        unknownDeletes(Y.decodeUpdate(rawDelta).ds.clients, stored.ds.clients),
      );
      const decoded = Y.decodeUpdate(delta);
      if (!decoded.structs.length && !decoded.ds.clients.size) {
        count++;
        continue;
      }
      const candidate = selected ? Y.mergeUpdates([selected, delta]) : delta;
      if (!fitsAppend(candidate)) break;
      selected = candidate;
      count++;
    }
    if (selected) {
      this.pending.splice(0, count);
      return { id: crypto.randomUUID(), state: encodeUpdate(selected) };
    }
    // Capture all raw client partitions, including structs with missing
    // prefixes that cannot appear in the integrated document state vector.
    const current = new Map<number, number>();
    for (const struct of Y.decodeUpdate(update).structs)
      current.set(
        struct.id.client,
        Math.max(
          current.get(struct.id.client) ?? 0,
          struct.id.clock + struct.length,
        ),
      );
    const partitions: Uint8Array[] = [];
    if (newDeletes) {
      const deletes = Y.diffUpdate(update, Y.encodeStateVector(current));
      if (!fitsAppend(deletes))
        throw new Error("A deletion set exceeds the append limit");
      partitions.push(deletes);
    }
    const structs = withoutDeletes(update);
    for (const client of current.keys()) {
      const target = new Map(current);
      target.set(client, 0);
      const candidate = Y.diffUpdate(structs, Y.encodeStateVector(target));
      if (!fitsAppend(candidate))
        throw new Error("A single client update exceeds the append limit");
      partitions.push(candidate);
    }
    if (!partitions.length)
      throw new Error("A deletion set exceeds the append limit");
    // The complete accepted state is captured in this immutable queue. Do not
    // re-encode unresolved structs after every ack: gaps cannot be represented
    // by a state vector. New document events make the state dirty again.
    this.pending = partitions;
    this.dirty = false;
    return this.nextBatch();
  }

  async flush(): Promise<void> {
    if (this.timer) clearTimeout(this.timer);
    this.timer = undefined;
    if (this.writing) {
      await this.writing;
      // A failed request retains the same id for an idempotent retry.
      if (this.retry) return;
      if (this.pending.length || this.dirty) return this.flush();
      return;
    }
    if (!this.retry && !this.pending.length && !this.dirty) return;
    let batch: { id: string; state: string };
    try {
      const next = this.retry ?? this.nextBatch();
      if (!next) {
        this.writeFailed = false;
        this.acceptedChanges = false;
        this.emit(this.acknowledged ? "saved" : "ready");
        return;
      }
      batch = next;
    } catch {
      this.writeFailed = true;
      this.emit("error");
      return;
    }
    this.retry = batch;
    this.writing = (async () => {
      try {
        const { error } = await this.append({
          p_id: batch.id,
          p_room: this.room,
          p_state: batch.state,
        });
        // An ambiguous network success can be retried with the same UUID.
        if (error) throw error;
        Y.applyUpdate(this.durableDoc, decodeUpdate(batch.state));
        this.retry = undefined;
        this.writeFailed = false;
        this.acknowledged = true;
        if (!this.pending.length && !this.dirty) this.acceptedChanges = false;
        this.emit(this.pending.length || this.dirty ? "saving" : "saved", true);
      } catch {
        this.writeFailed = true;
        this.emit("error");
        if (!this.stopped) this.schedule();
      }
    })();
    try {
      await this.writing;
    } finally {
      this.writing = undefined;
    }
    // Explicit flush and teardown drain every accepted batch, even after a
    // successful retry and even when listeners/timers have already stopped.
    if ((this.pending.length || this.dirty) && !this.retry) return this.flush();
  }
  async destroy() {
    if (this.stopped) return;
    this.stopped = true;
    this.doc.off("update", this.onUpdate);
    this.doc.off("afterTransaction", this.onAfterTransaction);
    if (this.poll) clearInterval(this.poll);
    if (this.timer) clearTimeout(this.timer);
    await this.flush();
    this.durableDoc.destroy();
  }
}
