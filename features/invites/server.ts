import type { SupabaseClient } from "@supabase/supabase-js";

class HttpError extends Error {
  constructor(
    message: string,
    readonly status: number,
  ) {
    super(message);
  }
}
function jsonError(message: string, status: number) {
  return Response.json(
    { error: message },
    { status, headers: { "Cache-Control": "no-store" } },
  );
}
export function escapeHtml(value: string) {
  return value.replace(
    /[&<>"']/g,
    (char) =>
      ({ "&": "&amp;", "<": "&lt;", ">": "&gt;", '"': "&quot;", "'": "&#39;" })[
        char
      ] as string,
  );
}
export async function invitePayload(request: Request) {
  const reader = request.body?.getReader();
  if (!reader) throw new HttpError("Invalid request body", 400);
  const chunks: Uint8Array[] = [];
  let size = 0;
  try {
    while (true) {
      const { value, done } = await reader.read();
      if (done) break;
      size += value.length;
      if (size > 4096) {
        await reader.cancel();
        throw new HttpError("Request body is too large", 413);
      }
      chunks.push(value);
    }
  } finally {
    reader.releaseLock();
  }
  const bytes = new Uint8Array(size);
  let offset = 0;
  for (const chunk of chunks) {
    bytes.set(chunk, offset);
    offset += chunk.length;
  }
  let value: unknown;
  try {
    value = JSON.parse(new TextDecoder().decode(bytes));
  } catch {
    throw new HttpError("Invalid request body", 400);
  }
  if (!value || typeof value !== "object" || Array.isArray(value))
    throw new HttpError("Invalid request body", 400);
  const row = value as Record<string, unknown>;
  const roomId =
    typeof row.roomId === "string" ? row.roomId.trim().toLowerCase() : "";
  const email =
    typeof row.email === "string" ? row.email.trim().toLowerCase() : "";
  if (
    !/^[a-z0-9]{8}$/.test(roomId) ||
    email.length > 254 ||
    !/^[^\s@]+@[^\s@]+\.[^\s@]+$/.test(email)
  )
    throw new HttpError(
      "A room code and valid email address are required",
      400,
    );
  return { roomId, email };
}

type Dependencies = {
  admin: SupabaseClient;
  caller: (token: string) => SupabaseClient;
  fetch: typeof fetch;
  redirectUrl: string;
  resendKey: string;
  from: string;
};
export function createInviteHandler(deps: Dependencies) {
  return async (request: Request) => {
    let reserved: string | null = null;
    let sent = false;
    let safeToInvalidate = true;
    try {
      const token = request.headers
        .get("authorization")
        ?.match(/^Bearer\s+(\S+)$/i)?.[1];
      if (!token) throw new HttpError("You must be signed in", 401);
      const { roomId, email } = await invitePayload(request);
      const { data: userData, error: userError } =
        await deps.admin.auth.getUser(token);
      if (userError || !userData.user)
        throw new HttpError("Your session has expired", 401);
      // The caller-scoped RPC enforces membership and serializes rate limits.
      const { data: invite, error: reserveError } = await deps
        .caller(token)
        .rpc("create_room_invite", { p_room_id: roomId, p_email: email });
      if (reserveError)
        throw new HttpError(
          reserveError.code === "P4290"
            ? "Too many invitations. Try again later."
            : "Could not create invitation for this room",
          reserveError.code === "P4290" ? 429 : 403,
        );
      if (
        !invite ||
        typeof invite.id !== "string" ||
        typeof invite.token !== "string"
      )
        throw new HttpError("Could not create invitation", 500);
      reserved = invite.id;
      const redirect = new URL("/", deps.redirectUrl);
      redirect.searchParams.set("inviteToken", invite.token);
      const { data: linkData, error: linkError } =
        await deps.admin.auth.admin.generateLink({
          type: "magiclink",
          email,
          options: { redirectTo: redirect.toString() },
        });
      if (linkError || !linkData.properties?.action_link)
        throw new HttpError("Could not generate sign in link", 502);
      safeToInvalidate = false;
      const response = await deps
        .fetch("https://api.resend.com/emails", {
          method: "POST",
          headers: {
            Authorization: `Bearer ${deps.resendKey}`,
            "Content-Type": "application/json",
          },
          signal: AbortSignal.timeout(8000),
          body: JSON.stringify({
            from: deps.from,
            to: [email],
            subject: "You have been invited to a Syncroom room",
            html: `<!doctype html><html lang="en"><body><h1>You have been invited to Syncroom</h1><p>Open this secure link to sign in and join the shared room.</p><a href="${escapeHtml(linkData.properties.action_link)}">Join the room</a><p>If you did not expect this invitation, you can ignore this email.</p></body></html>`,
          }),
        })
        .catch(() => {
          throw new HttpError(
            "Delivery status is unknown. The invitation remains valid; check with the recipient before retrying.",
            502,
          );
        });
      if (!response.ok) {
        safeToInvalidate = true;
        throw new HttpError(
          "Email delivery failed. Please try again later.",
          502,
        );
      }
      sent = true;
      let auditRecorded = false;
      try {
        const { error } = await deps.admin.from("room_changelog").insert({
          room_id: roomId,
          user_id: userData.user.id,
          action: "invite_sent",
          details: { email },
        });
        auditRecorded = !error;
      } catch {
        /* Delivery already succeeded; do not ask users to send it again. */
      }
      return Response.json(
        { sent: true, email, auditRecorded },
        { headers: { "Cache-Control": "no-store" } },
      );
    } catch (error) {
      if (reserved && !sent && safeToInvalidate) {
        // Expiring the same row is idempotent. Retain the attempt for rate limits
        // and retry once when PostgREST returns an error or the request throws.
        let expired = false;
        for (let attempt = 0; attempt < 2; attempt++) {
          try {
            const {
              data: expiredInvite,
              error: expiryError,
            }: {
              data: { id: string; expires_at: string } | null;
              error: unknown;
            } = await deps.admin
              .from("room_invites")
              .update({ expires_at: new Date(0).toISOString() })
              .eq("id", reserved)
              .select("id,expires_at")
              .maybeSingle();
            if (
              !expiryError &&
              expiredInvite?.id === reserved &&
              new Date(expiredInvite.expires_at).getTime() === 0
            ) {
              expired = true;
              break;
            }
          } catch {
            /* The next attempt can confirm an ambiguous update outcome. */
          }
        }
        if (!expired)
          return jsonError(
            "Email was not sent, but invitation expiry could not be confirmed. The invitation may remain valid; contact the room owner before retrying.",
            502,
          );
      }
      return error instanceof HttpError
        ? jsonError(error.message, error.status)
        : jsonError(
            "Invitation delivery is unavailable. Please try again later.",
            502,
          );
    }
  };
}
