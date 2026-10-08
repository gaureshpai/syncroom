import * as Y from "yjs";
import { WebsocketProvider } from "y-websocket";

export type RoomConnection = {
  doc: Y.Doc;
  text: Y.Text;
  provider: WebsocketProvider;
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
  const remoteUrl = process.env.NEXT_PUBLIC_YJS_WEBSOCKET_URL;
  if (!remoteUrl) {
    throw new Error(
      "NEXT_PUBLIC_YJS_WEBSOCKET_URL is required for collaboration",
    );
  }
  const doc = new Y.Doc();
  const text = doc.getText("document");
  const provider = new WebsocketProvider(remoteUrl, roomName, doc);
  let hydrated = false;

  const hydrate = (synced: boolean) => {
    if (!synced) return;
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
  const onProviderStatus = ({
    status,
  }: {
    status: "connecting" | "connected" | "disconnected";
  }) => onStatus(status);
  doc.on("update", onUpdate);
  provider.on("status", onProviderStatus);
  provider.on("sync", hydrate);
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
