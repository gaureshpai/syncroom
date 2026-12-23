import { createHash } from "node:crypto";

/** Only explicit hosted configuration permits contacting the mail provider.
 * Never fall back to the legacy Preview credentials. */
export function mailConfiguration(site: string) {
  const key = process.env.SYNCROOM_RESEND_API_KEY?.trim();
  const from = process.env.SYNCROOM_RESEND_FROM?.trim();
  if (
    process.env.SYNCROOM_INVITE_EMAIL !== "resend" ||
    !site.startsWith("https://") ||
    !key ||
    !from ||
    /[\r\n]/.test(from)
  )
    return null;
  return { key, from, site };
}

type MailConfig = NonNullable<ReturnType<typeof mailConfiguration>>;

/** The RPC has already claimed the exact link once. No automatic retries on
 * an ambiguous failure. Owners retain the independently issued manual link. */
export async function sendInvitation(
  config: MailConfig,
  recipient: string,
  token: string,
  transport: typeof fetch = fetch,
) {
  if (
    !/^[a-f0-9]{64}$/.test(token) ||
    typeof recipient !== "string" ||
    recipient.length > 254 ||
    !/^[^\s@,;<>]+@[^\s@,;<>]+\.[^\s@,;<>]+$/.test(recipient)
  )
    return "rejected";
  const url = new URL("/", config.site);
  url.searchParams.set("invite", token);
  try {
    const response = await transport("https://api.resend.com/emails", {
      method: "POST",
      redirect: "error",
      cache: "no-store",
      signal: AbortSignal.timeout(8000),
      headers: {
        "Content-Type": "application/json",
        Authorization: "Bearer " + config.key,
        "Idempotency-Key":
          "syncroom-" + createHash("sha256").update(token).digest("hex"),
      },
      body: JSON.stringify({
        from: config.from,
        to: [recipient],
        subject: "Invitation to a Syncroom document",
        text:
          "Sign in using this email address to open your invitation. The link expires 24 hours after creation.\n\n" +
          url.href +
          "\n\nIf you did not expect an invitation, ignore this message.",
      }),
    });
    if (response.ok) {
      const result = await response.json();
      return typeof result?.id === "string" && result.id
        ? "accepted"
        : "unknown";
    }
    return [400, 401, 403, 422].includes(response.status)
      ? "rejected"
      : "unknown";
  } catch {
    return "unknown";
  }
}
