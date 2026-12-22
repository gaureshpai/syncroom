"use client";
import { useCallback, useEffect, useRef, useState } from "react";
import * as Y from "yjs";

function encode(bytes: Uint8Array) {
  let s = "";
  for (let i = 0; i < bytes.length; i += 8192)
    s += String.fromCharCode(...bytes.subarray(i, i + 8192));
  return btoa(s);
}
const decode = (s: string) => Uint8Array.from(atob(s), (c) => c.charCodeAt(0));
type Peer = { name: string; id: string; clientId: string; cursor: unknown };
const empty = {
  doc: null as Y.Doc | null,
  role: "",
  peers: [] as Peer[],
  error: "",
  status: "Connecting",
  key: "",
};

export function useRoom(
  roomId: string,
  user: { id: string; hosted?: boolean },
) {
  const [view, set] = useState(empty);
  const [attempt, retry] = useState(0);
  const cursor = useRef<unknown>(null);
  const onCursor = useCallback((value: unknown) => {
    cursor.current = value;
  }, []);
  const userId = user.id;
  const key =
    (user.hosted ? "syncroom:supabase:outbox:" : "syncroom:outbox:") +
    userId +
    ":" +
    roomId +
    ":";
  useEffect(() => {
    if (!roomId) return;
    set({ ...empty, key, status: attempt ? "Reconnecting…" : "Connecting" });
    cursor.current = null;
    const doc = new Y.Doc();
    const clientId = crypto.getRandomValues(new Uint32Array(4)).join("-");
    let sequence = 0;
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
        return Object.keys(localStorage).some((id) => id.startsWith(key))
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
        for (const id of Object.keys(localStorage)) {
          if (!id.startsWith(key) || known.has(id)) continue;
          try {
            const saved = localStorage.getItem(id);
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
    const patch = (changes: Partial<typeof empty>) => {
      if (active) set((prev) => ({ ...prev, ...changes }));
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
        localStorage.setItem(slot, encode(update));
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
      let delay = user.hosted ? 1200 : 450;
      const count = pending.length;
      const keys = recovered.length;
      const sent = count ? Y.mergeUpdates(pending) : undefined;
      controller = new AbortController();
      const timeout = setTimeout(
        () => controller.abort(),
        user.hosted ? 60000 : 12000,
      );
      try {
        const res = await fetch("/api/local", {
          method: "POST",
          headers: { "Content-Type": "application/json" },
          signal: controller.signal,
          body: JSON.stringify({
            action: "sync",
            userId,
            roomId,
            clientId,
            cursor: cursor.current,
            vector: encode(Y.encodeStateVector(doc)),
            update: sent && encode(sent),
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
            retry((n) => n + 1);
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
        if (sent) {
          pending.splice(0, count);
          if (!pending.length) durable = true;
          try {
            for (const id of recovered.splice(0, keys))
              localStorage.removeItem(id);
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
    window.addEventListener("beforeunload", guard);
    const wake = () => schedule(0);
    window.addEventListener("online", wake);
    void exchange();
    return () => {
      active = false;
      clearTimeout(timer);
      controller?.abort();
      window.removeEventListener("online", wake);
      window.removeEventListener("beforeunload", guard);
      doc.off("update", changed);
      doc.destroy();
    };
  }, [key, userId, roomId, attempt, user.hosted]);
  return { ...(view.key === key ? view : empty), onCursor };
}
