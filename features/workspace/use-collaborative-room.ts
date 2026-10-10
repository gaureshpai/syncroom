import { useEffect, useRef, useState } from "react";
import type { RoomConnection } from "../../lib/yjs-room";

type Status = "connecting" | "connected" | "synced" | "disconnected" | "error";
export function useCollaborativeRoom(roomId: string, initialTitle: string) {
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
            if (active) setSaved(value);
          },
        );
        roomRef.current = connection;
      })
      .catch(() => {
        if (active) setRoomStatus("error");
      });
    return () => {
      active = false;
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
