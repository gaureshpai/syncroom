"use client";

import { useState } from "react";

type Props = {
  user: { id: string; hosted?: boolean };
  roomId: string;
  unsafe?: boolean;
};

export function DeviceReport({ user, roomId, unsafe = false }: Props) {
  const [device, setDevice] = useState("");
  const [message, setMessage] = useState("");
  function download() {
    const label = device.trim();
    if (!label) return setMessage("Enter a device label.");
    try {
      const backend = user.hosted ? "supabase" : "sqlite";
      const prefix = `${user.hosted ? "syncroom:supabase:outbox:" : "syncroom:outbox:"}${user.id}:${roomId}:`;
      const records = Object.keys(localStorage)
        .filter((key) => key.startsWith(prefix))
        .sort()
        .map((key) => ({ key, update: localStorage.getItem(key) }))
        .filter(
          (item): item is { key: string; update: string } =>
            item.update !== null,
        );
      const clientIds = [
        ...new Set(
          records.map((item) => item.key.slice(prefix.length).split(":")[0]),
        ),
      ];
      const report = {
        format: "syncroom-device-report-v1",
        account: user.id,
        origin: location.origin,
        backend,
        roomId,
        exportedAt: new Date().toISOString(),
        devices: [
          {
            id: label,
            clientId: clientIds.length === 1 ? clientIds[0] : "multiple",
            evidence: unsafe ? "unknown" : records.length ? "pending" : "none",
            records,
          },
        ],
      };
      const blob = new Blob([JSON.stringify(report, null, 2)], {
        type: "application/json",
      });
      const url = URL.createObjectURL(blob);
      const anchor = document.createElement("a");
      anchor.href = url;
      anchor.download = `syncroom-device-${label.replace(/[^a-zA-Z0-9_-]/g, "_")}.json`;
      anchor.click();
      URL.revokeObjectURL(url);
      setMessage(
        unsafe
          ? "Exported known records, but this tab has memory-only or saving edits. Download the document text and keep this tab open."
          : `Exported ${records.length} local record(s). Keep this file private.`,
      );
    } catch {
      setMessage(
        "Browser storage could not be read. Keep this tab open and do not clear site data.",
      );
    }
  }
  return (
    <section aria-label="Export local device report">
      <label>
        Device label{" "}
        <input
          value={device}
          onChange={(event) => setDevice(event.target.value)}
          maxLength={80}
        />
      </label>
      <p>
        This report may contain unsaved document edits. It stays on this device
        and is not uploaded. Exporting does not clear local data.
        {unsafe
          ? " The current editor state may include edits missing from browser storage. Download the document text before closing this tab."
          : ""}
      </p>
      <button type="button" onClick={download}>
        Export device report
      </button>
      {message && <p role="status">{message}</p>}
    </section>
  );
}
