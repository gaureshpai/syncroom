import { useEffect, useRef, useState } from "react";
import type { RoomConnection } from "../../lib/yjs-room";

type Status = "connecting" | "connected" | "synced" | "disconnected" | "error";
export function useCollaborativeRoom(
  roomId: string,
  initialTitle: string,
  hasPendingActivity?: () => boolean,
) {
  const pendingActivity = useRef(hasPendingActivity);
  pendingActivity.current = hasPendingActivity;
  const [content, setContent] = useState("");
  const [titleDraft, setTitleDraft] = useState(initialTitle);
  const [roomStatus, setRoomStatus] = useState<Status>("connecting");
  const [saved, setSaved] = useState(false);
  const roomRef = useRef<RoomConnection | null>(null);
  const titleRef = useRef(initialTitle);
  const seed = useRef({ roomId, title: initialTitle });
  if (seed.current.roomId !== roomId)
    seed.current = { roomId, title: initialTitle };
  useEffect(() => {
    let active = true;
    let connection: RoomConnection | undefined;
    const beforeUnload = (event: BeforeUnloadEvent) => {
      if (!connection?.hasPendingChanges && !pendingActivity.current?.())
        return;
      event.preventDefault();
      // Register before constructing the provider: its window listener destroys
      // the live room even when the user subsequently cancels the close prompt.
      event.stopImmediatePropagation();
      event.returnValue = "Unsaved changes";
    };
    window.addEventListener("beforeunload", beforeUnload, true);
    setContent("");
    setTitleDraft(seed.current.title);
    setSaved(false);
    setRoomStatus("connecting");
    void import("../../lib/yjs-room")
      .then(({ connectToRoom }) => {
        if (!active) return;
        connection = connectToRoom(
          roomId,
          "",
          (value) => {
            if (active) setContent(value);
          },
          (status) => {
            if (active) setRoomStatus(status);
          },
          seed.current.title,
          (value) => {
            if (active) {
              titleRef.current = value;
              setTitleDraft(value);
            }
          },
          (value) => {
            if (!active) return;
            setSaved(value);
          },
        );
        roomRef.current = connection;
      })
      .catch(() => {
        if (active) setRoomStatus("error");
      });
    return () => {
      active = false;
      window.removeEventListener("beforeunload", beforeUnload, true);
      roomRef.current = null;
      void connection?.disconnect();
    };
    // The seed belongs to this connection. Snapshot refetches must not recreate
    // a Y.Doc or replace its authoritative metadata.
  }, [roomId]);
  return {
    content,
    setContent,
    titleDraft,
    setTitleDraft,
    roomStatus,
    saved,
    setSaved,
    roomRef,
    titleRef,
  };
}
