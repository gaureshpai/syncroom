import { useState } from "react";

/** A deliberate second step after the owner creates a recipient-bound link. */
export function InvitationEmail({
  link,
  roomId,
}: {
  link: string;
  roomId: string;
}) {
  const [status, setStatus] = useState("");
  if (status) return <p role="status">{status}</p>;
  return (
    <button
      type="button"
      className="sr-secondary"
      onClick={async () => {
        setStatus("Sending invitation…");
        try {
          const response = await fetch("/api/local", {
            method: "POST",
            headers: { "Content-Type": "application/json" },
            body: JSON.stringify({
              action: "emailInvite",
              roomId,
              token: new URL(link).searchParams.get("invite"),
            }),
          });
          const result = await response.json();
          if (response.ok && result.delivery === "accepted")
            return setStatus(
              "Email accepted by the provider. Delivery is not confirmed.",
            );
          if (response.ok && result.delivery === "rejected")
            return setStatus(
              "Email rejected. Check the address and share the link manually.",
            );
        } catch {}
        setStatus(
          "Delivery unconfirmed. Check with the recipient before sharing the link manually.",
        );
      }}
    >
      Email this link
    </button>
  );
}
