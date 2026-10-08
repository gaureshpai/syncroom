import * as Y from "yjs";
import { WebsocketProvider } from "y-websocket";

export type RoomConnection = {
  doc: Y.Doc;
  text: Y.Text;
  channel: BroadcastChannel | null;
  provider: WebsocketProvider | null;
  disconnect: () => void;
};

export function connectToLocalRoom(
  roomName: string,
  initialValue: string,
  onText: (value: string) => void,
): RoomConnection {
  const doc = new Y.Doc();
  const text = doc.getText("document");
  const remoteUrl = process.env.NEXT_PUBLIC_YJS_WEBSOCKET_URL;
  const provider = remoteUrl
    ? new WebsocketProvider(remoteUrl, roomName, doc)
    : null;
  const channel =
    provider || typeof BroadcastChannel === "undefined"
      ? null
      : new BroadcastChannel(`syncroom:${roomName}`);
  let hydrated = false;

  const hydrate = () => {
    if (text.length === 0 && initialValue)
      doc.transact(() => text.insert(0, initialValue), "hydrate");
  };
  if (provider) provider.on("sync", hydrate);
  else hydrate();
  hydrated = true;

  const onUpdate = (update: Uint8Array, origin: unknown) => {
    if (origin !== "remote" && hydrated) channel?.postMessage(update);
    onText(text.toString());
    window.localStorage.setItem(`syncroom:${roomName}`, text.toString());
  };
  const onMessage = (event: MessageEvent<ArrayBuffer | Uint8Array>) => {
    const update =
      event.data instanceof Uint8Array
        ? event.data
        : new Uint8Array(event.data);
    Y.applyUpdate(doc, update, "remote");
  };
  doc.on("update", onUpdate);
  channel?.addEventListener("message", onMessage);
  onText(text.toString());

  return {
    doc,
    text,
    channel,
    provider,
    disconnect: () => {
      doc.off("update", onUpdate);
      channel?.removeEventListener("message", onMessage);
      channel?.close();
      provider?.destroy();
      doc.destroy();
    },
  };
}

export function replaceRoomText(room: RoomConnection, value: string) {
  room.doc.transact(() => {
    room.text.delete(0, room.text.length);
    room.text.insert(0, value);
  }, "local");
}
