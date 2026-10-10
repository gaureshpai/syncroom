import { useQuery } from "@tanstack/react-query";
import type { SupabaseClient } from "@supabase/supabase-js";
import { RoomApi } from "./api";
import type { Snapshot } from "./types";

// Scope caches to the authenticated identity as well as the room.
export const roomKey = (userId: string, roomId: string) =>
  ["room", userId, roomId] as const;
export function useRoomSnapshot(
  userId: string,
  room: Snapshot,
  client: SupabaseClient | null,
) {
  return useQuery({
    queryKey: roomKey(userId, room.id),
    queryFn: ({ signal }) => {
      if (!client) throw new Error("Supabase is not configured");
      return new RoomApi(client).snapshot(room.id, signal);
    },
    initialData: room,
    enabled: Boolean(client),
    staleTime: 5000,
    refetchInterval: 15000,
    retry: 1,
  });
}
