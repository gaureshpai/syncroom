import * as Y from "yjs";
import { SupabaseProvider } from "@supabase-labs/y-supabase";
import { createRoomTitleReader } from "./room-title";
import { RoomPersistence } from "./room-persistence";
import { roomRealtimeClient } from "./room-realtime";
import { roomAppendReadiness, roomUpdateAppender } from "./room-update-api";
import { getSupabaseBrowserClient } from "./supabase";

// Leave ample room below the database's 2 MiB base64 update limit for CRDT
// metadata and concurrent edits. Count bytes, rather than UTF-16 characters.
export const MAX_DOCUMENT_BYTES = 256 * 1024;

export type RoomConnection = {
  doc: Y.Doc;
  text: Y.Text;
  metadata: Y.Map<unknown>;
  provider: SupabaseProvider;
  readonly hasPendingWrites: boolean;
  readonly hasPendingChanges: boolean;
  flush: () => Promise<boolean>;
  disconnect: () => Promise<void>;
};

export function connectToRoom(
  roomName: string,
  initialValue: string,
  onText: (value: string) => void,
  onStatus: (
    status: "connecting" | "connected" | "synced" | "disconnected" | "error",
  ) => void,
  initialTitle = "",
  onTitle: (value: string) => void = () => {},
  onSaved: (saved: boolean) => void = () => {},
): RoomConnection {
  const supabase = getSupabaseBrowserClient();
  if (!supabase)
    throw new Error("Supabase URL and anon key are required for collaboration");
  const doc = new Y.Doc();
  const text = doc.getText("document");
  const metadata = doc.getMap<unknown>("metadata");
  const readTitle = createRoomTitleReader(initialTitle);
  const provider = new SupabaseProvider(
    roomName,
    doc,
    roomRealtimeClient(supabase),
    {
      awareness: true,
      persistence: false,
    },
  );
  let hydrated = false;
  let persistenceFailed = false;
  let disposed = false;
  const reportStatus = () => {
    if (disposed) return;
    onStatus(
      persistenceFailed
        ? "error"
        : hydrated && provider.getStatus() === "connected"
          ? "synced"
          : provider.getStatus(),
    );
  };

  const hydrate = () => {
    if (disposed) return;
    if (text.length === 0 && initialValue)
      doc.transact(() => text.insert(0, initialValue), "hydrate");
    if (!metadata.has("title") && initialTitle)
      doc.transact(() => metadata.set("title", initialTitle), "hydrate");
    hydrated = true;
    onText(text.toString());
    onTitle(readTitle(metadata.get("title")));
    reportStatus();
  };

  const onUpdate = (_update: Uint8Array, _origin: unknown) => {
    if (!hydrated) return;
    onText(text.toString());
  };
  const onProviderStatus = (
    status: "connecting" | "connected" | "disconnected",
  ) => {
    reportStatus();
    if (status === "connected") void persistence.pull();
  };
  const onProviderError = () => onStatus("error");
  const onMetadataChange = () => onTitle(readTitle(metadata.get("title")));
  const persistence = new RoomPersistence(
    roomName,
    doc,
    supabase,
    (state, recoveryVerified) => {
      if (disposed) return;
      // Queuing broadcasts and no-op flushes do not establish database recovery.
      if (state === "error") persistenceFailed = true;
      else if (recoveryVerified) persistenceFailed = false;
      if (state === "ready" && recoveryVerified) hydrate();
      onSaved(state === "saved" && !persistenceFailed);
      reportStatus();
    },
    roomUpdateAppender(supabase),
    roomAppendReadiness(supabase, roomName),
  );
  doc.on("update", onUpdate);
  metadata.observe(onMetadataChange);
  provider.on("status", onProviderStatus);
  provider.on("error", onProviderError);

  onStatus("connecting");
  onText(initialValue);

  return {
    doc,
    text,
    metadata,
    provider,
    get hasPendingWrites() {
      return persistence.hasPendingWrites;
    },
    get hasPendingChanges() {
      return persistence.hasPendingChanges;
    },
    flush: async () => {
      await persistence.flush();
      return !persistence.hasPendingWrites;
    },
    disconnect: async () => {
      if (disposed) return;
      disposed = true;
      doc.off("update", onUpdate);
      metadata.unobserve(onMetadataChange);
      provider.off("status", onProviderStatus);
      provider.off("error", onProviderError);
      await persistence.destroy();
      provider.destroy();
      doc.destroy();
    },
  };
}

export function replaceRoomText(
  room: RoomConnection,
  value: string,
  origin: "local" | "remote" = "local",
) {
  if (new TextEncoder().encode(value).byteLength > MAX_DOCUMENT_BYTES)
    throw new Error(
      "This edit exceeds the 256 KiB document limit. Your previous text is unchanged; shorten the edit and retry.",
    );
  const current = room.text.toString();
  let start = 0;
  while (
    start < current.length &&
    start < value.length &&
    current[start] === value[start]
  )
    start += 1;
  // Yjs encodes UTF-16 strings. Keep a surrogate pair in the same edit so
  // encoding an update cannot turn half of an emoji into a replacement glyph.
  if (start > 0 && /[\uDC00-\uDFFF]/.test(current[start] ?? value[start] ?? ""))
    start -= 1;
  let currentEnd = current.length;
  let valueEnd = value.length;
  while (
    currentEnd > start &&
    valueEnd > start &&
    current[currentEnd - 1] === value[valueEnd - 1]
  ) {
    currentEnd -= 1;
    valueEnd -= 1;
  }
  if (
    currentEnd < current.length &&
    /[\uDC00-\uDFFF]/.test(current[currentEnd])
  ) {
    currentEnd += 1;
    valueEnd += 1;
  }
  room.doc.transact(() => {
    if (currentEnd > start) room.text.delete(start, currentEnd - start);
    if (valueEnd > start) room.text.insert(start, value.slice(start, valueEnd));
  }, origin);
}

export function replaceRoomTitle(room: RoomConnection, value: string) {
  room.doc.transact(() => room.metadata.set("title", value), "local");
}
