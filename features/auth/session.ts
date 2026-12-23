import type { SupabaseClient } from "@supabase/supabase-js";

const callbacks = new WeakMap<
  SupabaseClient,
  { key: string; promise: Promise<void> }
>();
// Deduplicate one-time callbacks across React StrictMode effect remounts.
export async function consumeAuthCallback(
  client: SupabaseClient,
  href: string,
  replace: (url: string) => void,
) {
  const url = new URL(href);
  const code = url.searchParams.get("code");
  const hash = new URLSearchParams(url.hash.slice(1));
  const access = hash.get("access_token"),
    refresh = hash.get("refresh_token");
  const recovery =
    url.searchParams.get("type") === "recovery" ||
    hash.get("type") === "recovery";
  const key = code ?? (access && refresh ? access : null);
  if (url.searchParams.get("type") === "recovery") {
    url.searchParams.delete("type");
    if (!key) replace(`${url.pathname}${url.search}${url.hash}`);
  }
  const rejected = url.searchParams.has("error") || hash.has("error");
  if (rejected || (!key && (access !== null || refresh !== null))) {
    const cancelled =
      !code &&
      !access &&
      !refresh &&
      !recovery &&
      (url.searchParams.get("error") ?? hash.get("error")) ===
        "access_denied" &&
      !url.searchParams.has("error_code") &&
      !hash.has("error_code");
    url.searchParams.delete("code");
    for (const parameter of [
      "type",
      "error",
      "error_code",
      "error_description",
    ])
      url.searchParams.delete(parameter);
    url.hash = "";
    replace(`${url.pathname}${url.search}`);
    if (cancelled)
      throw new Error("Sign-in was cancelled. Try again or use email.");
    throw new Error(
      rejected
        ? "Sign-in link is invalid or expired. Request a new link."
        : "Sign-in link is incomplete. Request a new link.",
    );
  }
  if (!key) return false;
  let callback = callbacks.get(client);
  if (callback?.key !== key) {
    callback = {
      key,
      promise: (async () => {
        const result = code
          ? await client.auth.exchangeCodeForSession(code)
          : await client.auth.setSession({
              access_token: access as string,
              refresh_token: refresh as string,
            });
        if (result.error) throw new Error(result.error.message);
      })(),
    };
    callbacks.set(client, callback);
  }
  try {
    await callback.promise;
    return recovery;
  } finally {
    url.searchParams.delete("code");
    url.hash = "";
    replace(`${url.pathname}${url.search}`);
    callbacks.delete(client);
  }
}
