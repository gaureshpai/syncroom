"use client";
import { useEffect, useState } from "react";
import { LoadingScreen } from "./LoadingScreen";

/** Browser storage is origin-specific. Never forward queued bytes or account IDs. */
export function AliasRecovery({ site }: { site: string }) {
  const [destination, setDestination] = useState("");
  useEffect(() => {
    if (location.origin === site) return;
    const url = site + "/" + location.search + location.hash;
    try {
      if (
        !Object.keys(localStorage).some(
          (key) =>
            key.startsWith("syncroom:supabase:outbox:") ||
            key.startsWith("syncroom:outbox:"),
        )
      ) {
        location.replace(url);
        return;
      }
    } catch {
      // An inaccessible store cannot establish that the outbox is empty.
    }
    setDestination(url);
  }, [site]);
  if (!destination) return <LoadingScreen />;
  return (
    <main className="sr-empty">
      <h1>Check local drafts before switching sites</h1>
      <p role="alert">
        This address may have unsynced edits. The new site cannot read them.
        Keep this browser profile and any open document tabs. Do not clear site
        data.
      </p>
      <p>
        Download text from each open tab. Use Compare draft on the new site
        before copying missing edits. If you cannot open a draft, contact the
        operator for recovery at this address.
      </p>
      <a href={destination} target="_blank" rel="noopener noreferrer">
        Open Syncroom in a new tab
      </a>
    </main>
  );
}
