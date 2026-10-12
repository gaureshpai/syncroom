import type { SupabaseClient } from "@supabase/supabase-js";
import { RoomApi } from "./api";
import type { Room, Snapshot } from "./types";

const invitations = new WeakMap<
  SupabaseClient,
  { key: string; acceptance: Promise<Room>; result?: Promise<Snapshot> }
>();
export function acceptInvitation(
  client: SupabaseClient,
  userId: string,
  token: string,
) {
  const key = `${userId}:${token}`;
  const current = invitations.get(client);
  if (current?.key === key && current.result) return current.result;
  const api = new RoomApi(client);
  const entry =
    current?.key === key
      ? current
      : { key, acceptance: api.acceptInvite(token), result: undefined };
  const result = entry.acceptance.then((room) => api.snapshot(room.id));
  entry.result = result;
  invitations.set(client, entry);
  // Retry failed acceptance, but retain successful one-time membership grants
  // when only the subsequent snapshot read fails.
  void entry.acceptance.catch(() => {
    if (invitations.get(client) === entry) invitations.delete(client);
  });
  void result.catch(() => {
    if (entry.result === result) entry.result = undefined;
  });
  return result;
}
