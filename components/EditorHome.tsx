"use client";
import { LoadingScreen } from "./LoadingScreen";
import dynamic from "next/dynamic";
import { useState } from "react";

const Syncroom = dynamic(() => import("./Syncroom"), {
  ssr: false,
  loading: () => <LoadingScreen />,
});
export default function EditorHome({
  showNotices = true,
}: {
  showNotices?: boolean;
}) {
  return <Syncroom showNotices={showNotices} />;
}

/** Allow local cookie clearance even when the hosted room database is down. */
export function OutageSignOut() {
  const [notice, setNotice] = useState("");
  const [busy, setBusy] = useState(false);
  async function signOut() {
    setBusy(true);
    try {
      const response = await fetch("/api/local", {
        method: "POST",
        headers: { "Content-Type": "application/json" },
        body: JSON.stringify({ action: "logout" }),
      });
      if (!response.ok) throw Error();
      const result = await response.json();
      setNotice(
        result.revocationUnconfirmed
          ? "Signed out in this browser. Remote revocation was not confirmed."
          : "Signed out in this browser.",
      );
    } catch {
      setNotice("Sign-out failed. Please retry.");
    } finally {
      setBusy(false);
    }
  }
  return (
    <div>
      <button type="button" disabled={busy} onClick={signOut}>
        Sign out of this browser
      </button>
      {notice && <p role="status">{notice}</p>}
    </div>
  );
}
