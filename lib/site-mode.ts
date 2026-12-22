import { origin } from "./hosted/auth";

type Environment = Record<string, string | undefined>;

/** Decide once per request for both the homepage and all write surfaces.
 * A configuration typo must never open a fresh database or fall back to old writes. */
export function siteMode(env: Environment = process.env) {
  const mode = env.SYNCROOM_SITE_MODE;
  if (mode === undefined || mode === "legacy")
    return env.SYNCROOM_CUTOVER ? "blocked" : "legacy";
  if (mode !== "editor") return "blocked";
  if (env.SYNCROOM_BACKEND === "sqlite") {
    return !env.SYNCROOM_CUTOVER &&
      env.SYNCROOM_DB?.trim() &&
      !env.VERCEL &&
      !env.VERCEL_ENV &&
      !env.VERCEL_TARGET_ENV &&
      !env.VERCEL_REGION &&
      !env.VERCEL_URL
      ? "editor"
      : "blocked";
  }
  if (
    env.SYNCROOM_BACKEND !== "supabase" ||
    !env.SUPABASE_PUBLISHABLE_KEY?.trim() ||
    !env.SYNCROOM_SUPABASE_SECRET_KEY?.trim() ||
    env.SYNCROOM_CUTOVER !== "confirmed"
  )
    return "blocked";
  try {
    if (
      origin(env.NEXT_PUBLIC_SUPABASE_URL) === origin(env.SUPABASE_URL) &&
      origin(env.NEXT_PUBLIC_SITE_URL) === origin(env.SYNCROOM_SITE_URL)
    )
      return "editor";
  } catch {
    // Invalid or missing project or site origin.
  }
  return "blocked";
}

export function unavailable() {
  return Response.json(
    {
      status: "unavailable",
      error: "Syncroom is unavailable. Keep unsaved documents open.",
    },
    { status: 503, headers: { "Cache-Control": "no-store" } },
  );
}
