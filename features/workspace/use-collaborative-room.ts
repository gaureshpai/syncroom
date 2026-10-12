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
    let guardingUnload = false;
    let guardRefresh: ReturnType<typeof setTimeout> | undefined;
    const beforeUnload = (event: BeforeUnloadEvent) => {
      if (!connection?.hasPendingChanges) return;
      event.preventDefault();
      // The provider destroys itself in a bubbling beforeunload listener even
      // when closure is cancelled. Keep the live room intact during the prompt.
      event.stopImmediatePropagation();
      event.returnValue = "Unsaved changes";
    };
    const updateUnloadGuard = () => {
      if (!active) return;
      const pending = Boolean(connection?.hasPendingChanges);
      if (pending === guardingUnload) return;
      guardingUnload = pending;
      if (pending) window.addEventListener("beforeunload", beforeUnload, true);
      else window.removeEventListener("beforeunload", beforeUnload, true);
    };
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
            updateUnloadGuard();
            // The acknowledgement callback runs before flush clears its
            // in-flight promise. Recheck once that promise has settled.
            if (guardRefresh) clearTimeout(guardRefresh);
            guardRefresh = setTimeout(updateUnloadGuard, 0);
          },
        );
        roomRef.current = connection;
        updateUnloadGuard();
      })
      .catch(() => {
        if (active) setRoomStatus("error");
      });
    return () => {
      active = false;
      if (guardRefresh) clearTimeout(guardRefresh);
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
