import * as Y from "yjs";
import { SupabaseProvider } from "@supabase-labs/y-supabase";
import { getSupabaseBrowserClient } from "./supabase";

export type RoomConnection = {
  doc: Y.Doc;
  text: Y.Text;
  provider: SupabaseProvider;
  disconnect: () => void;
};

export function connectToRoom(
  roomName: string,
  initialValue: string,
  onText: (value: string) => void,
  onStatus: (
    status: "connecting" | "connected" | "synced" | "disconnected",
  ) => void,
): RoomConnection {
  const supabase = getSupabaseBrowserClient();
  if (!supabase)
    throw new Error("Supabase URL and anon key are required for collaboration");
  const doc = new Y.Doc();
  const text = doc.getText("document");
  const provider = new SupabaseProvider(roomName, doc, supabase, {
    awareness: true,
    persistence: { table: "yjs_documents", storeTimeout: 1000 },
  });
  let hydrated = false;

  const hydrate = () => {
    if (text.length === 0 && initialValue)
      doc.transact(() => text.insert(0, initialValue), "hydrate");
    hydrated = true;
    onText(text.toString());
    onStatus("synced");
  };

  const onUpdate = (_update: Uint8Array, _origin: unknown) => {
    if (!hydrated) return;
    onText(text.toString());
  };
  const onProviderStatus = (
    status: "connecting" | "connected" | "disconnected",
  ) => onStatus(status);
  const persistence = provider.getPersistence();
  doc.on("update", onUpdate);
  provider.on("status", onProviderStatus);
  persistence?.on("synced", hydrate);
  onStatus("connecting");
  onText(initialValue);

  return {
    doc,
    text,
    provider,
    disconnect: () => {
      doc.off("update", onUpdate);
      provider.off("status", onProviderStatus);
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
  room.doc.transact(() => {
    room.text.delete(0, room.text.length);
    room.text.insert(0, value);
  }, origin);
}
