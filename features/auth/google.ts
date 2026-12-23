import type { SupabaseClient } from "@supabase/supabase-js";

const pending = "syncroom.google.invitation";

/** The verifier cookie and code exchange must stay on the initiating origin. */
export function googleOrigin(configured: string | undefined, current: string) {
  try {
    const url = new URL(configured || current);
    if (
      url.username ||
      url.password ||
      url.pathname !== "/" ||
      url.search ||
      url.hash
    )
      return null;
    const local = ["localhost", "127.0.0.1", "[::1]"].includes(url.hostname);
    if (!configured && !local) return null;
    if (
      url.protocol !== "https:" &&
      !(local && url.protocol === "http:" && url.origin === current)
    )
      return null;
    return url.origin;
  } catch {
    return null;
  }
}

export async function startGoogle(client: SupabaseClient) {
  const origin = googleOrigin(
    process.env.NEXT_PUBLIC_SITE_URL,
    location.origin,
  );
  if (origin !== location.origin)
    throw Error("Open Syncroom on its primary site to sign in.");
  const invite = new URL(location.href).searchParams.get("inviteToken");
  // Never forward a private invitation, callback query or fragment to a provider.
  const { data, error } = await client.auth.signInWithOAuth({
    provider: "google",
    options: { redirectTo: origin + "/", skipBrowserRedirect: true },
  });
  if (error || !data.url) throw Error("Google sign-in is unavailable.");
  const url = new URL(data.url);
  const base = new URL(process.env.NEXT_PUBLIC_SUPABASE_URL || "");
  if (
    url.origin !== base.origin ||
    url.username ||
    url.password ||
    url.pathname !== "/auth/v1/authorize" ||
    url.searchParams.get("provider") !== "google" ||
    url.searchParams.get("redirect_to") !== origin + "/" ||
    url.searchParams.get("code_challenge_method")?.toLowerCase() !== "s256" ||
    !url.searchParams.get("code_challenge")
  )
    throw Error("Invalid authorization request.");
  try {
    sessionStorage.removeItem(pending);
    if (invite)
      sessionStorage.setItem(
        pending,
        JSON.stringify({ invite, expires: Date.now() + 600000 }),
      );
  } catch {
    if (invite) throw Error("Could not keep invitation.");
  }
  location.assign(url.href);
}

/** Only restore a short-lived pending invite after a successful PKCE return in this tab. */
export function finishGoogle(resume: boolean) {
  try {
    const value = sessionStorage.getItem(pending);
    sessionStorage.removeItem(pending);
    if (!resume || !value) return;
    const { invite, expires } = JSON.parse(value);
    if (
      typeof invite !== "string" ||
      !invite ||
      !Number.isFinite(expires) ||
      expires <= Date.now()
    )
      return;
    const url = new URL(location.href);
    if (!url.searchParams.has("inviteToken")) {
      url.searchParams.set("inviteToken", invite);
      history.replaceState({}, "", url.pathname + url.search);
    }
  } catch {
    // A storage failure must not invalidate an already established session.
  }
}
