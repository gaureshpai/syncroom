import type { SupabaseClient } from "@supabase/supabase-js";
import type { AppendRoomUpdate, CheckRoomAppend } from "./room-persistence";

async function confirmed(
  client: SupabaseClient,
  request: typeof fetch,
  room: string,
  init: RequestInit,
  acknowledgement: "saved" | "ready",
) {
  try {
    const { data, error } = await client.auth.getSession();
    if (error || !data.session?.access_token)
      return { error: new Error("A signed-in session is required") };
    const response = await request(
      `/api/rooms/${encodeURIComponent(room)}/updates`,
      {
        ...init,
        headers: {
          ...init.headers,
          Authorization: `Bearer ${data.session.access_token}`,
        },
        redirect: "error",
        signal: AbortSignal.timeout(20000),
      },
    );
    if (!response.ok || (await response.json())?.[acknowledgement] !== true)
      return { error: new Error("The update path was not acknowledged") };
    return { error: null };
  } catch {
    return { error: new Error("Update persistence is unavailable") };
  }
}

export function roomUpdateAppender(
  client: SupabaseClient,
  request: typeof fetch = fetch,
): AppendRoomUpdate {
  return (update) =>
    confirmed(
      client,
      request,
      update.p_room,
      {
        method: "POST",
        headers: { "Content-Type": "application/json" },
        body: JSON.stringify({ id: update.p_id, state: update.p_state }),
      },
      "saved",
    );
}

export function roomAppendReadiness(
  client: SupabaseClient,
  room: string,
  request: typeof fetch = fetch,
): CheckRoomAppend {
  return () =>
    confirmed(
      client,
      request,
      room,
      { method: "GET", cache: "no-store" },
      "ready",
    );
}
