import { siteMode, unavailable } from "../../../../lib/site-mode";
import { retired } from "../../../../app/api/retired";
import { createClient } from "@supabase/supabase-js";
import { createInviteHandler } from "../../../../features/invites/server";
import { siteUrl } from "../../../../lib/site-url";

export async function POST(request: Request) {
  const mode = siteMode();
  if (mode !== "legacy") return mode === "editor" ? retired() : unavailable();
  const url = process.env.NEXT_PUBLIC_SUPABASE_URL;
  const publicKey =
    process.env.NEXT_PUBLIC_SUPABASE_PUBLISHABLE_KEY ||
    process.env.NEXT_PUBLIC_SUPABASE_ANON_KEY;
  const serviceKey = process.env.SUPABASE_SERVICE_ROLE_KEY;
  const resendKey = process.env.RESEND_API_KEY;
  const from = process.env.RESEND_FROM_EMAIL;
  if (!url || !publicKey || !serviceKey || !resendKey || !from)
    return Response.json(
      { error: "Server email delivery is not configured" },
      { status: 503 },
    );
  const options = { auth: { autoRefreshToken: false, persistSession: false } };
  try {
    return await createInviteHandler({
      admin: createClient(url, serviceKey, options),
      caller: (token) =>
        createClient(url, publicKey, {
          ...options,
          global: { headers: { Authorization: `Bearer ${token}` } },
        }),
      fetch,
      redirectUrl: siteUrl(),
      resendKey,
      from,
    })(request);
  } catch {
    return Response.json(
      { error: "Server email delivery is not configured" },
      { status: 503 },
    );
  }
}
