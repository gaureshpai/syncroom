import { createHash, randomBytes } from "node:crypto";
import { NextResponse } from "next/server";
import { createClient } from "@supabase/supabase-js";

const siteUrl =
  process.env.NEXT_PUBLIC_SITE_URL ?? "https://syncroom-omega.vercel.app";

function jsonError(message: string, status = 400) {
  return NextResponse.json({ error: message }, { status });
}

export async function POST(request: Request) {
  const url = process.env.NEXT_PUBLIC_SUPABASE_URL;
  const serviceRoleKey = process.env.SUPABASE_SERVICE_ROLE_KEY;
  const resendKey = process.env.RESEND_API_KEY;
  const from = process.env.RESEND_FROM_EMAIL;
  const authorization = request.headers.get("authorization");
  const accessToken = authorization?.replace(/^Bearer\s+/i, "");

  if (!url || !serviceRoleKey || !resendKey || !from) {
    return jsonError("Server email delivery is not configured", 503);
  }
  if (!accessToken) return jsonError("You must be signed in", 401);

  let payload: { roomId?: string; email?: string };
  try {
    payload = await request.json();
  } catch {
    return jsonError("Invalid request body");
  }

  const roomId = payload.roomId?.trim().toLowerCase();
  const email = payload.email?.trim().toLowerCase();
  if (!roomId || !email?.includes("@")) {
    return jsonError("A room code and valid email address are required");
  }

  const admin = createClient(url, serviceRoleKey, {
    auth: { autoRefreshToken: false, persistSession: false },
  });
  const { data: userData, error: userError } =
    await admin.auth.getUser(accessToken);
  if (userError || !userData.user)
    return jsonError("Your session has expired", 401);

  const { data: membership, error: membershipError } = await admin
    .from("room_members")
    .select("room_id")
    .eq("room_id", roomId)
    .eq("user_id", userData.user.id)
    .maybeSingle();
  if (membershipError || !membership)
    return jsonError("You are not a member of this room", 403);

  const rawToken = randomBytes(24).toString("hex");
  const tokenHash = createHash("sha256").update(rawToken).digest("hex");
  const { error: inviteError } = await admin.from("room_invites").insert({
    room_id: roomId,
    email,
    token_hash: tokenHash,
    invited_by: userData.user.id,
  });
  if (inviteError) return jsonError(inviteError.message, 500);

  const { data: linkData, error: linkError } =
    await admin.auth.admin.generateLink({
      type: "magiclink",
      email,
      options: { redirectTo: `${siteUrl}/?inviteToken=${rawToken}` },
    });
  if (linkError || !linkData.properties?.action_link) {
    return jsonError(
      linkError?.message ?? "Could not generate sign in link",
      500,
    );
  }

  const emailResponse = await fetch("https://api.resend.com/emails", {
    method: "POST",
    headers: {
      Authorization: `Bearer ${resendKey}`,
      "Content-Type": "application/json",
    },
    body: JSON.stringify({
      from,
      to: [email],
      subject: "You have been invited to a Syncroom room",
      html: `<!doctype html><html lang="en"><body style="margin:0;background:#f6f8f7;color:#17211c;font-family:Arial,sans-serif"><table role="presentation" width="100%" cellpadding="0" cellspacing="0" style="padding:40px 16px"><tr><td align="center"><table role="presentation" width="100%" cellpadding="0" cellspacing="0" style="max-width:520px;background:#fff;border:1px solid #dce7e0;border-radius:12px;padding:40px"><tr><td><img src="${siteUrl}/icon.svg" width="48" height="48" alt="Syncroom" style="display:block;border-radius:12px;margin-bottom:24px"><p style="margin:0 0 8px;color:#128c55;font-size:12px;font-weight:bold;letter-spacing:1.5px;text-transform:uppercase">Syncroom</p><h1 style="margin:0 0 16px;font-size:28px;line-height:1.2">You have been invited</h1><p style="margin:0 0 24px;color:#6d7b73;font-size:15px;line-height:1.6">Open the secure link below to join the shared room. Your account will be signed in and the invitation accepted in one step.</p><a href="${linkData.properties.action_link}" style="display:inline-block;background:#128c55;color:#fff;text-decoration:none;border-radius:8px;padding:12px 18px;font-size:14px;font-weight:bold">Join the room</a><p style="margin:28px 0 0;color:#7b8a81;font-size:12px;line-height:1.5">If you did not expect this invitation, you can ignore this email.</p></td></tr></table></td></tr></table></body></html>`,
    }),
  });
  if (!emailResponse.ok) {
    const details = await emailResponse.text();
    return jsonError(`Resend failed: ${details}`, 502);
  }

  await admin.from("room_changelog").insert({
    room_id: roomId,
    user_id: userData.user.id,
    action: "invite_sent",
    details: { email },
  });
  return NextResponse.json({ sent: true, email });
}
