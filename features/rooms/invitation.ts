import type { SupabaseClient } from "@supabase/supabase-js";
import { RoomApi } from "./api";
import type { Snapshot } from "./types";

const invitations = new WeakMap<
  SupabaseClient,
  { key: string; result: Promise<Snapshot> }
>();
export function acceptInvitation(
  client: SupabaseClient,
  userId: string,
  token: string,
) {
  const key = `${userId}:${token}`;
  const current = invitations.get(client);
  if (current?.key === key) return current.result;
  const api = new RoomApi(client);
  const result = api.acceptInvite(token).then((room) => api.snapshot(room.id));
  invitations.set(client, { key, result });
  // A failed acceptance can be retried. Successful one-time acceptance remains
  // shared across remounts until the caller removes the URL token.
  void result.catch(() => {
    if (invitations.get(client)?.result === result) invitations.delete(client);
  });
  return result;
}
