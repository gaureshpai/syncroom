export function inviteEmails(value: string) {
  const emails = [
    ...new Set(
      value
        .split(/[\s,;]+/)
        .filter(Boolean)
        .map((email) => email.trim().toLowerCase()),
    ),
  ];
  if (
    !emails.length ||
    emails.length > 20 ||
    emails.some(
      (email) =>
        email.length > 254 || !/^[^\s@]+@[^\s@]+\.[^\s@]+$/.test(email),
    )
  )
    throw new Error("Enter up to 20 valid email addresses.");
  return emails;
}
export async function deliverInvites(
  roomId: string,
  emails: string[],
  accessToken: string,
  fetcher: typeof fetch = fetch,
) {
  if (!accessToken) throw new Error("Your session has expired. Sign in again.");
  let sent = 0;
  const failed: string[] = [];
  for (const email of emails) {
    try {
      const response = await fetcher("/api/invites/email", {
        method: "POST",
        headers: {
          Authorization: `Bearer ${accessToken}`,
          "Content-Type": "application/json",
        },
        body: JSON.stringify({ roomId, email }),
        signal: AbortSignal.timeout(15000),
      });
      const payload: unknown = await response.json().catch(() => null);
      if (response.ok) sent++;
      else {
        const error =
          payload &&
          typeof payload === "object" &&
          "error" in payload &&
          typeof payload.error === "string"
            ? payload.error
            : "Could not send";
        failed.push(`${email}: ${error}`);
      }
    } catch {
      failed.push(`${email}: Delivery unavailable`);
    }
  }
  return { sent, failed };
}
