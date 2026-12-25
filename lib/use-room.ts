"use client";
import { useCallback, useEffect, useRef, useState } from "react";
import { openRoom, type RoomView } from "./room-session";

const empty: RoomView & { key: string } = {
  doc: null,
  role: "",
  peers: [],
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
  const session = useRef<ReturnType<typeof openRoom> | null>(null);
  const onCursor = useCallback((value: unknown) => {
    cursor.current = value;
    session.current?.moved();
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
    const room = openRoom({
      roomId,
      userId,
      hosted: user.hosted,
      key,
      cursor: () => cursor.current,
      onChange: (changes) => set((prev) => ({ ...prev, ...changes })),
      onReopen: () => retry((n) => n + 1),
    });
    session.current = room;
    return () => {
      session.current = null;
      room.close();
    };
  }, [key, userId, roomId, attempt, user.hosted]);
  return { ...(view.key === key ? view : empty), onCursor };
}
