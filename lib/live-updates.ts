import type { SupabaseClient } from "@supabase/supabase-js";
import type { ListenPass } from "./hosted/listen";

export type Listener = {
  topic: string;
  renew: (token: string) => void;
  stop: () => void;
};

/** Hear announcements for one room. Edits never travel this way. */
export function listen(
  pass: ListenPass,
  onEvent: (event: string, payload: Record<string, unknown>) => void,
  onState: (joined: boolean) => void,
): Listener {
  let { token } = pass;
  let stopped = false;
  let client: SupabaseClient | undefined;
  import("@supabase/supabase-js")
    .then(async ({ createClient }) => {
      if (stopped) return;
      client = createClient(pass.url, pass.key, {
        accessToken: async () => token,
      });
      // A private channel is refused if it joins before the token is set.
      await client.realtime.setAuth();
      if (stopped) return;
      client
        .channel(pass.topic, { config: { private: true } })
        .on("broadcast", { event: "*" }, ({ event, payload }) => {
          if (!stopped) onEvent(event, payload ?? {});
        })
        .subscribe((status) => {
          if (!stopped) onState(status === "SUBSCRIBED");
        });
    })
    .catch(() => {
      if (!stopped) onState(false);
    });
  return {
    topic: pass.topic,
    renew(next) {
      token = next;
      void client?.realtime.setAuth();
    },
    stop() {
      stopped = true;
      void client?.removeAllChannels();
      void client?.realtime.disconnect();
    },
  };
}
