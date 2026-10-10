import type { SupabaseClient } from "@supabase/supabase-js";
import * as Y from "yjs";

export type PersistenceState =
  | "loading"
  | "ready"
  | "saving"
  | "saved"
  | "error";
export function encodeUpdate(update: Uint8Array) {
  let value = "";
  for (const byte of update) value += String.fromCharCode(byte);
  return btoa(value);
}
export function decodeUpdate(value: string) {
  return Uint8Array.from(atob(value), (character) => character.charCodeAt(0));
}

// Append immutable CRDT deltas. Concurrent writes never replace another
// browser's state. Polling repairs missed broadcasts and reconnect gaps.
export class RoomPersistence {
  private pending: Uint8Array[] = [];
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
    private onState: (state: PersistenceState) => void,
    private delay = 1000,
  ) {
    doc.on("update", this.onUpdate);
    this.ready = this.load();
    this.poll = setInterval(() => {
      void this.pull();
    }, 10000);
  }

  private emit(state: PersistenceState) {
    if (!this.stopped) this.onState(state);
  }
  private onUpdate = (update: Uint8Array, origin: unknown) => {
    if (this.stopped || origin === this || this.replayingDurable) return;
    // A broadcast is not a durable acknowledgement. Persist received deltas
    // alongside local edits so their CRDT dependencies survive sender loss.
    this.pending.push(update);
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
      if (this.stopped) return;
      this.loaded = true;
      this.emit("ready");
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
        this.emit(
          this.writeFailed
            ? "error"
            : this.hasPendingWrites
              ? "saving"
              : this.acknowledged
                ? "saved"
                : "ready",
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
    return Boolean(this.pending.length || this.retry || this.writing);
  }

  async flush(): Promise<void> {
    if (this.timer) clearTimeout(this.timer);
    this.timer = undefined;
    if (this.writing) {
      await this.writing;
      // A failed request retains the same id for an idempotent retry.
      if (this.retry) return;
      if (this.pending.length) return this.flush();
      return;
    }
    if (!this.retry && !this.pending.length) return;
    const batch = this.retry ?? {
      id: crypto.randomUUID(),
      // Broadcast structs can integrate only when a later database replay supplies
      // their predecessors. Compare with known durable structs rather than
      // trusting update-event origins to identify every unsaved dependency.
      state: encodeUpdate(
        Y.mergeUpdates([
          ...this.pending.splice(0),
          Y.encodeStateAsUpdate(this.doc, Y.encodeStateVector(this.durableDoc)),
        ]),
      ),
    };
    this.retry = batch;
    this.writing = (async () => {
      try {
        const { error } = await this.client.rpc("append_room_update", {
          p_id: batch.id,
          p_room: this.room,
          p_state: batch.state,
        });
        // An ambiguous network success can be retried with the same UUID.
        if (error && error.code !== "23505") throw error;
        Y.applyUpdate(this.durableDoc, decodeUpdate(batch.state));
        this.retry = undefined;
        this.writeFailed = false;
        this.acknowledged = true;
        this.emit(this.pending.length ? "saving" : "saved");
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
    if (this.pending.length && !this.stopped && !this.retry) this.schedule();
  }
  async destroy() {
    if (this.stopped) return;
    this.stopped = true;
    this.doc.off("update", this.onUpdate);
    if (this.poll) clearInterval(this.poll);
    if (this.timer) clearTimeout(this.timer);
    await this.flush();
    this.durableDoc.destroy();
  }
}
