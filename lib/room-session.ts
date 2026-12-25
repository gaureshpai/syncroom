import * as Y from "yjs";

function encode(bytes: Uint8Array) {
  let s = "";
  for (let i = 0; i < bytes.length; i += 8192)
    s += String.fromCharCode(...bytes.subarray(i, i + 8192));
  return btoa(s);
}
const decode = (s: string) => Uint8Array.from(atob(s), (c) => c.charCodeAt(0));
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
  let writable = false;
  let timer: ReturnType<typeof setTimeout>,
    active = true,
    busy = false,
    ready = false;
  const pending: Uint8Array[] = [];
  let durable = true;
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
  function recover() {
    recoveryWarning = "";
    try {
      const known = new Set(recovered);
      for (const id of Object.keys(storage())) {
        if (!id.startsWith(key) || known.has(id)) continue;
        try {
          const saved = storage().getItem(id);
          if (saved === null) continue;
          const update = decode(saved);
          Y.applyUpdate(doc, update, "wire");
          pending.push(update);
          recovered.push(id);
        } catch {
          recoveryWarning =
            "Some local edits could not be recovered. Keep this browser profile and contact the operator.";
        }
      }
    } catch {
      recoveryWarning =
        "Unable to check local edits. Restore browser storage access and reload.";
    }
  }
  let controller: AbortController;
  const patch = (changes: Partial<RoomView>) => {
    if (active) onChange(changes);
  };
  function schedule(ms: number) {
    clearTimeout(timer);
    if (active) timer = setTimeout(exchange, ms);
  }
  function changed(update: Uint8Array, origin: unknown) {
    if (origin === "wire" || !active || !writable) return;
    pending.push(update);
    try {
      const slot = key + clientId + ":" + sequence++;
      storage().setItem(slot, encode(update));
      recovered.push(slot);
    } catch {
      durable = false;
    }
    patch({ status: durable ? "Saving…" : "Keep tab open · storage full" });
    if (!busy && pending.length === 1) schedule(90);
  }
  doc.on("update", changed);
  async function exchange() {
    if (!active || busy) return;
    busy = true;
    let delay = hosted ? 1200 : 450;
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
          cursor: cursor(),
          vector: encode(Y.encodeStateVector(doc)),
          update: sent && encode(sent),
          known: full ? undefined : known,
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
      if (!active) return;
      if (!res.ok) {
        if (res.status >= 500 || res.status === 429) throw Error();
        // A retry destroys this Y.Doc. Where storage failed, it is the
        // only surviving copy. Freeze it for export without sending again.
        if (!durable && pending.length) {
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
      const wasWritable = writable;
      writable = body.role !== "viewer";
      if (body.update) Y.applyUpdate(doc, decode(body.update), "wire");
      known = body.version;
      if (full) fullReadAt = Date.now() + fullReadEvery;
      if (sent) {
        pending.splice(0, count);
        if (!pending.length) durable = true;
        try {
          for (const id of recovered.splice(0, keys)) storage().removeItem(id);
        } catch {}
      }
      // This also covers a viewer regaining edit access without reloading.
      if (writable && !wasWritable) {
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
        error: recoveryWarning,
        status: pending.length
          ? durable
            ? "Saving…"
            : "Keep tab open · storage full"
          : recoveryWarning
            ? "Check local edits"
            : viewerDraft || "Saved",
      });
      if (pending.length) delay = 20;
    } catch {
      delay = 1600;
      patch({
        peers: [],
        status: !ready
          ? "Reconnecting…"
          : !pending.length
            ? "Offline"
            : durable
              ? "Offline · changes on this device"
              : "Offline · keep tab open",
      });
    } finally {
      clearTimeout(timeout);
      busy = false;
      schedule(delay);
    }
  }
  function guard(event: BeforeUnloadEvent) {
    if (!durable && pending.length) {
      event.preventDefault();
      event.returnValue = true;
    }
  }
  events.addEventListener("beforeunload", guard);
  const wake = () => schedule(0);
  events.addEventListener("online", wake);
  void exchange();
  return () => {
    active = false;
    clearTimeout(timer);
    controller?.abort();
    events.removeEventListener("online", wake);
    events.removeEventListener("beforeunload", guard);
    doc.off("update", changed);
    doc.destroy();
  };
}
