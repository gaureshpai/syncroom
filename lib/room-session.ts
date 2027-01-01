import * as Y from "yjs";
import type { ListenPass } from "./hosted/listen";
import { editorVersion } from "./editor-version";
import { type Listener, listen } from "./live-updates";
import { decode, encode, pack, unpack } from "./packed";

export type Peer = {
  name: string;
  id: string;
  clientId: string;
  cursor: unknown;
};
export type RoomView = {
  doc: Y.Doc | null;
  role: string;
  peers: Peer[];
  error: string;
  status: string;
};
type Options = {
  roomId: string;
  userId: string;
  hosted?: boolean;
  /** Prefix of this account's pending edits for this room. */
  key: string;
  cursor: () => unknown;
  onChange: (changes: Partial<RoomView>) => void;
  /** Reopen from the server copy after edit access was withdrawn. */
  onReopen: () => void;
  // Tests run several tabs in one process, each with its own cookies and storage.
  request?: (path: string, init: RequestInit) => Promise<Response>;
  storage?: () => Storage;
  events?: Pick<Window, "addEventListener" | "removeEventListener">;
};

// Read the whole document again now and then, in case the server copy was
// restored from a backup and reused a version number.
const fullReadEvery = 5 * 60000;

/** Keep one tab's copy of a room in step with the server until it is closed. */
export function openRoom({
  roomId,
  userId,
  hosted,
  key,
  cursor,
  onChange,
  onReopen,
  request = (path, init) => fetch(path, init),
  storage = () => localStorage,
  events = window,
}: Options) {
  const doc = new Y.Doc();
  const clientId = crypto.getRandomValues(new Uint32Array(4)).join("-");
  let sequence = 0;
  let known: number | undefined;
  let fullReadAt = 0;
  // Announcements only decide when to ask the server. If they stop, the tab
  // returns to regular polling, so nothing depends on them arriving.
  let live: Listener | undefined;
  let joined = false;
  let askAt = 0;
  let failures = 0;
  let quiet = 0;
  // Saving a long document takes a while. Leave as long a gap between saves,
  // so typing goes out in fewer, larger batches.
  let pace = 0;
  let capacity = "";
  let heard = 0;
  let again = false;
  let startedAt = 0;
  let due = 0;
  let lastCursor = "null";
  let writable = false;
  let timer: ReturnType<typeof setTimeout>,
    active = true,
    busy = false,
    ready = false;
  const pending: Uint8Array[] = [];
  const memoryOnly = new Set<Uint8Array>();
  const recovered: string[] = [];
  let recoveryWarning = "";
  let viewerDraft = "";
  // A viewer must see the authorized server copy, never a recovered draft.
  // Still surface any queued records so "Saved" cannot hide pending work.
  function inspectViewerDraft() {
    try {
      return Object.keys(storage()).some((id) => id.startsWith(key))
        ? "Local edits pending"
        : "";
    } catch {
      return "Check local edits";
    }
  }
  // Acknowledgement removes exactly the slots included in this request.
  // A damaged slot must neither block later edits nor be silently discarded.
  let incomplete = false;
  function recover() {
    incomplete = false;
    // Yjs accepts a delta whose parent or earlier clock is absent. Test the
    // entire batch on a fork so enumeration order cannot hide a dependency.
    const probe = new Y.Doc();
    const batch: { id: string; update: Uint8Array }[] = [];
    recoveryWarning = "";
    try {
      const known = new Set(recovered);
      for (const id of Object.keys(storage())) {
        if (!id.startsWith(key) || known.has(id)) continue;
        try {
          const saved = storage().getItem(id);
          if (saved === null) continue;
          const update = decode(saved);
          if (!batch.length) Y.applyUpdate(probe, Y.encodeStateAsUpdate(doc));
          Y.applyUpdate(probe, update);
          batch.push({ id, update });
        } catch {
          recoveryWarning =
            "Some local edits could not be recovered. Keep this browser profile and contact the operator.";
        }
      }
    } catch {
      recoveryWarning =
        "Unable to check local edits. Restore browser storage access and reload.";
    }
    if (batch.length && (probe.store.pendingStructs || probe.store.pendingDs)) {
      incomplete = true;
      recoveryWarning =
        "Local edits need earlier changes. Keep this profile, reconnect the original device, then reopen the document. No local records were cleared.";
    } else {
      for (const { id, update } of batch) {
        Y.applyUpdate(doc, update, "wire");
        pending.push(update);
        recovered.push(id);
      }
    }
    probe.destroy();
  }
  let controller: AbortController;
  const patch = (changes: Partial<RoomView>) => {
    if (active) onChange(changes);
  };
  function schedule(ms: number) {
    clearTimeout(timer);
    due = Date.now() + ms;
    if (active) timer = setTimeout(exchange, ms);
  }
  /** Bring the next exchange forward, never back. */
  function soon(ms: number) {
    if (busy) again = true;
    else if (Date.now() + ms < due) schedule(ms);
  }
  function mute() {
    live?.stop();
    live = undefined;
    joined = false;
  }
  function follow(pass: ListenPass) {
    askAt = Date.now() + Math.max(10, pass.ttl - 60) * 1000;
    if (live?.topic === pass.topic) return live.renew(pass.token);
    mute();
    const current = listen(
      pass,
      (event, payload) => {
        if (!active || live !== current) return;
        // At most four reads a second, however fast others type.
        const gap = Math.max(0, startedAt + 250 - Date.now());
        if (event === "saved") {
          const version = Number(payload.version);
          if (version <= (known ?? -1)) return;
          heard = version;
          if (!busy) soon(gap);
        } else if (payload.clientId !== clientId) soon(gap);
      },
      (ok) => {
        if (!active || live !== current) return;
        joined = ok;
        if (ok) {
          failures = 0;
          // Catch up on anything saved while the channel was opening.
          return soon(0);
        }
        mute();
        askAt = Date.now() + Math.min(300, 10 * 2 ** failures++) * 1000;
        soon(1200);
      },
    );
    live = current;
  }
  function changed(update: Uint8Array, origin: unknown) {
    if (origin === "wire" || !active || !writable) return;
    pending.push(update);
    memoryOnly.add(update);
    try {
      // If quota recovers mid-session, persist the missing prefix together
      // with the next delta. A later delta alone may be impossible to apply.
      for (const bytes of memoryOnly) {
        const slot = key + clientId + ":" + sequence++;
        storage().setItem(slot, encode(bytes));
        recovered.push(slot);
        memoryOnly.delete(bytes);
      }
    } catch {
      // Retain the original bytes in memory until persisted or acknowledged.
    }
    patch({
      status: !memoryOnly.size ? "Saving…" : "Keep tab open · storage full",
    });
    if (!busy && pending.length === 1)
      schedule(Math.max(pace, hosted ? 180 : 90));
  }
  doc.on("update", changed);
  async function exchange() {
    if (!active || busy) return;
    busy = true;
    again = false;
    startedAt = Date.now();
    let delay = 1600;
    const position = cursor();
    lastCursor = JSON.stringify(position ?? null);
    const count = pending.length;
    const keys = recovered.length;
    const sent = count ? Y.mergeUpdates(pending) : undefined;
    const full = known === undefined || Date.now() >= fullReadAt;
    controller = new AbortController();
    const timeout = setTimeout(
      () => controller.abort(),
      hosted ? 60000 : 12000,
    );
    try {
      const res = await request("/api/local", {
        method: "POST",
        headers: { "Content-Type": "application/json" },
        signal: controller.signal,
        body: JSON.stringify({
          action: "sync",
          userId,
          roomId,
          clientId,
          editorVersion,
          cursor: position,
          vector: encode(Y.encodeStateVector(doc)),
          ...(sent && (await pack("update", sent))),
          known: full ? undefined : known,
          topic: hosted && Date.now() >= askAt ? "" : live?.topic,
        }),
      });
      if (res.status === 413) {
        writable = false;
        patch({
          role: "viewer",
          status: "Not saved",
          error: ready
            ? "Document too large. Copy or export your edits before closing this tab."
            : "This document exceeds the server limit. Open it on a host with a larger limit.",
        });
        active = false;
        return;
      }
      const body = await res.json();
      if (sent) {
        const took = Date.now() - startedAt;
        pace = took < 1000 ? 0 : Math.min(3000, took);
      }
      if (!active) return;
      if (!res.ok) {
        if (res.status >= 500 || res.status === 429) throw Error();
        // A retry destroys this Y.Doc. Where storage failed, it is the
        // only surviving copy. Freeze it for export without sending again.
        if (memoryOnly.size) {
          writable = false;
          patch({
            role: "viewer",
            peers: [],
            status: "Not saved · local draft",
            error:
              "Sync stopped. These edits are only in this tab. Download a copy before leaving.",
          });
          active = false;
          return;
        }
        if (res.status === 403 && sent) {
          active = false;
          onReopen();
          return;
        }
        patch({
          doc: null,
          peers: [],
          error: body.error || "Access denied",
          status: "Disconnected",
        });
        active = false;
        return;
      }
      const update = body.update && (await unpack(body.update, body.packed));
      if (!active) return;
      const wasWritable = writable;
      writable = body.role !== "viewer";
      const advanced = body.version !== known || (!hosted && full);
      if (update) Y.applyUpdate(doc, update, "wire");
      quiet = sent || advanced || again ? 0 : Math.min(8, quiet + 1);
      if (typeof body.capacity === "number")
        capacity =
          body.capacity >= 0.8
            ? "Document near size limit. Download a copy and continue in a new document before it fills."
            : "";
      known = body.version;
      if (full) fullReadAt = Date.now() + fullReadEvery;
      if (body.live) follow(body.live);
      if (sent) {
        for (const update of pending.splice(0, count))
          memoryOnly.delete(update);
        try {
          for (const id of recovered.splice(0, keys)) storage().removeItem(id);
        } catch {
          recoveryWarning =
            "Edits saved, but this device could not clear its local queue. Keep the profile and recheck before switching devices.";
        }
      }
      // This also covers a viewer regaining edit access without reloading.
      if (writable && (!wasWritable || (incomplete && advanced))) {
        viewerDraft = "";
        recover();
      }
      if (!writable && (!ready || wasWritable))
        viewerDraft = inspectViewerDraft();
      ready = true;
      patch({
        doc,
        role: body.role,
        peers: body.peers ?? [],
        error: recoveryWarning || capacity,
        status: pending.length
          ? !memoryOnly.size
            ? "Saving…"
            : "Keep tab open · storage full"
          : recoveryWarning
            ? "Check local edits"
            : viewerDraft || "Saved",
      });
      // Presence lasts 12 seconds, so even a listening tab checks in by then.
      delay = pending.length
        ? Math.max(pace, 20)
        : again || heard > (known ?? -1)
          ? 250
          : !hosted
            ? 450
            : joined
              ? 8000
              : quiet >= 4
                ? 3000
                : 1200;
      heard = 0;
    } catch {
      // The channel may be dead too. Start a new one once the server answers.
      mute();
      askAt = 0;
      patch({
        peers: [],
        status: !ready
          ? "Reconnecting…"
          : !pending.length
            ? "Offline"
            : !memoryOnly.size
              ? "Offline · changes on this device"
              : "Offline · keep tab open",
      });
    } finally {
      clearTimeout(timeout);
      busy = false;
      if (active) schedule(delay);
      else mute();
    }
  }
  function guard(event: BeforeUnloadEvent) {
    if (memoryOnly.size) {
      event.preventDefault();
      event.returnValue = true;
    }
  }
  events.addEventListener("beforeunload", guard);
  const wake = () => schedule(0);
  events.addEventListener("online", wake);
  void exchange();
  return {
    /** Share a new cursor position without waiting for the next check. */
    moved() {
      if (joined && JSON.stringify(cursor() ?? null) !== lastCursor) soon(400);
    },
    close() {
      active = false;
      mute();
      clearTimeout(timer);
      controller?.abort();
      events.removeEventListener("online", wake);
      events.removeEventListener("beforeunload", guard);
      doc.off("update", changed);
      doc.destroy();
    },
  };
}
