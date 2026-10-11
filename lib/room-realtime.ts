import type { SupabaseClient } from "@supabase/supabase-js";

// y-supabase 0.1.0 does not expose channel options. Keep this compatibility
// boundary narrow: persistence/auth use the original client; only channel
// creation is namespaced and forced private. Never mutate the shared client.
export function roomRealtimeClient(client: SupabaseClient): SupabaseClient {
  return new Proxy(client, {
    get(target, property) {
      if (property === "channel") {
        return (
          name: string,
          options?: Parameters<SupabaseClient["channel"]>[1],
        ) =>
          target.channel(`room:${name}`, {
            ...options,
            config: { ...options?.config, private: true },
          });
      }
      const value = Reflect.get(target, property, target);
      return typeof value === "function" ? value.bind(target) : value;
    },
  });
}
