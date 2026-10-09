import * as Y from "yjs";
import { SupabaseProvider } from "@supabase-labs/y-supabase";
import { roomRealtimeClient } from "./room-realtime";
import { getSupabaseBrowserClient } from "./supabase";

export type RoomConnection = {
  doc: Y.Doc;
  text: Y.Text;
  metadata: Y.Map<string>;
  provider: SupabaseProvider;
  disconnect: () => void;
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
): RoomConnection {
  const supabase = getSupabaseBrowserClient();
  if (!supabase)
    throw new Error("Supabase URL and anon key are required for collaboration");
  const doc = new Y.Doc();
  const text = doc.getText("document");
  const metadata = doc.getMap<string>("metadata");
  const provider = new SupabaseProvider(
    roomName,
    doc,
    roomRealtimeClient(supabase),
    {
      awareness: true,
      persistence: { table: "yjs_documents", storeTimeout: 1000 },
    },
  );
  let hydrated = false;
  let persistenceFailed = false;

  const hydrate = () => {
    if (persistenceFailed) return;
    if (text.length === 0 && initialValue)
      doc.transact(() => text.insert(0, initialValue), "hydrate");
    if (!metadata.has("title") && initialTitle)
      doc.transact(() => metadata.set("title", initialTitle), "hydrate");
    hydrated = true;
    onText(text.toString());
    onTitle(metadata.get("title") ?? initialTitle);
    onStatus("synced");
  };

  const onUpdate = (_update: Uint8Array, _origin: unknown) => {
    if (!hydrated) return;
    onText(text.toString());
  };
  const onProviderStatus = (
    status: "connecting" | "connected" | "disconnected",
  ) => onStatus(status);
  const onProviderError = () => onStatus("error");
  const onMetadataChange = () => onTitle(metadata.get("title") ?? initialTitle);
  const onPersistenceError = () => {
    persistenceFailed = true;
    onStatus("error");
  };
  const persistence = provider.getPersistence();
  doc.on("update", onUpdate);
  metadata.observe(onMetadataChange);
  provider.on("status", onProviderStatus);
  provider.on("error", onProviderError);
  persistence?.on("error", onPersistenceError);
  persistence?.on("synced", hydrate);
  onStatus("connecting");
  onText(initialValue);

  return {
    doc,
    text,
    metadata,
    provider,
    disconnect: () => {
      doc.off("update", onUpdate);
      metadata.unobserve(onMetadataChange);
      provider.off("status", onProviderStatus);
      provider.off("error", onProviderError);
      persistence?.off("error", onPersistenceError);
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
  const current = room.text.toString();
  let start = 0;
  while (
    start < current.length &&
    start < value.length &&
    current[start] === value[start]
  )
    start += 1;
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
  room.doc.transact(() => {
    if (currentEnd > start) room.text.delete(start, currentEnd - start);
    if (valueEnd > start) room.text.insert(start, value.slice(start, valueEnd));
  }, origin);
}

export function replaceRoomTitle(room: RoomConnection, value: string) {
  room.doc.transact(() => room.metadata.set("title", value), "local");
}
