"use client";

import { useEffect, useRef, useState } from "react";
import { LoadingScreen } from "./LoadingScreen";

/** Turn one chosen file into a new document, then open it. */
export function UploadDocx({
  file,
  actorId,
  open,
}: {
  file: File;
  actorId: string;
  open: (roomId: string) => void;
}) {
  const [step, setStep] = useState("Reading the document…");
  const [error, setError] = useState("");
  const [done, setDone] = useState<{ roomId: string; changes: string[] }>();
  const show = useRef(open);
  show.current = open;
  useEffect(() => {
    const cancel = new AbortController();
    // Strict mode mounts twice in development. Start only the lasting one.
    const timer = setTimeout(async () => {
      try {
        const { uploadDocx } = await import("../lib/docx/upload");
        const result = await uploadDocx(file, {
          actorId,
          signal: cancel.signal,
          onStep: (next) => {
            if (!cancel.signal.aborted) setStep(next);
          },
        });
        if (cancel.signal.aborted) return;
        if (result.changes.length) setDone(result);
        else show.current(result.roomId);
      } catch (e) {
        if (cancel.signal.aborted) return;
        console.error("Word upload failed", e);
        const known = e instanceof Error && e.name === "DocxError";
        setError(
          known
            ? e.message
            : "This document could not be opened. Nothing was created.",
        );
      }
    });
    return () => {
      clearTimeout(timer);
      cancel.abort();
    };
  }, [file, actorId]);
  return (
    <div className="sr-upload">
      <p>
        <strong>{file.name}</strong>
      </p>
      {error ? (
        <p role="alert" className="sr-error">
          {error}
        </p>
      ) : done ? (
        <>
          <p>Your document is ready. Some things look different here:</p>
          <ul>
            {done.changes.map((change) => (
              <li key={change}>{change}</li>
            ))}
          </ul>
          <button
            type="button"
            className="sr-primary"
            onClick={() => open(done.roomId)}
          >
            Open document
          </button>
        </>
      ) : (
        <>
          <LoadingScreen size="inline" label={step} />
          <small>
            Keep this tab open. Long documents can take a minute. Closing this
            window cancels the upload.
          </small>
        </>
      )}
    </div>
  );
}
