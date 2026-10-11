import type { SupabaseClient } from "@supabase/supabase-js";
import type { AppendRoomUpdate } from "./room-persistence";

export function roomUpdateAppender(
  client: SupabaseClient,
  request: typeof fetch = fetch,
): AppendRoomUpdate {
  return async (update) => {
    try {
      const { data, error } = await client.auth.getSession();
      if (error || !data.session?.access_token)
        return { error: new Error("A signed-in session is required") };
      const response = await request(
        `/api/rooms/${encodeURIComponent(update.p_room)}/updates`,
        {
          method: "POST",
          headers: {
            "Content-Type": "application/json",
            Authorization: `Bearer ${data.session.access_token}`,
          },
          body: JSON.stringify({ id: update.p_id, state: update.p_state }),
          redirect: "error",
          signal: AbortSignal.timeout(20000),
        },
      );
      if (!response.ok || (await response.json())?.saved !== true)
        return { error: new Error("The update was not acknowledged") };
      return { error: null };
    } catch {
      return { error: new Error("Update persistence is unavailable") };
    }
  };
}
