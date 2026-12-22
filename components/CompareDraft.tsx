import { useRef, useState } from "react";

/** Compare an old Download text export locally. Never upload or apply it automatically. */
export function CompareDraft({ current }: { current: string }) {
  const dialog = useRef<HTMLDialogElement>(null);
  const [draft, setDraft] = useState<string>();
  const [error, setError] = useState("");
  const seq = useRef(0);
  return (
    <>
      <button type="button" onClick={() => dialog.current?.showModal()}>
        Compare draft
      </button>
      <dialog
        ref={dialog}
        style={{
          width: "min(840px,95vw)",
          border: "1px solid #ddd",
          borderRadius: 12,
        }}
        onClose={() => {
          seq.current++;
          setDraft(undefined);
          setError("");
        }}
      >
        <h2>Compare a local draft</h2>
        <p>
          Select a UTF-8 text export from the previous editor. Only you can see
          this comparison. Copy the changes you want, then close and paste them
          into the document.
        </p>
        <input
          aria-label="Local text export"
          type="file"
          accept=".txt,text/plain"
          onChange={async (e) => {
            const file = e.currentTarget.files?.[0];
            e.currentTarget.value = "";
            const request = ++seq.current;
            setError("");
            setDraft(undefined);
            if (!file) return;
            try {
              if (file.size > 8_000_000) throw Error();
              const text = new TextDecoder("utf-8", { fatal: true }).decode(
                await file.arrayBuffer(),
              );
              if (request === seq.current) setDraft(text);
            } catch {
              if (request === seq.current)
                setError(
                  "Choose a valid UTF-8 text file up to 8 MB. Keep the original.",
                );
            }
          }}
        />
        {error && <p role="alert">{error}</p>}
        {draft !== undefined && (
          <>
            <p>
              {draft.replace(/\r\n?/g, "\n") === current
                ? "Text matches. Check the title and formatting separately."
                : "Text differs. Review both copies before editing."}
            </p>
            <div style={{ display: "flex", gap: 12 }}>
              {["Current document", "Local draft"].map((label, i) => (
                <label style={{ flex: 1 }} key={label}>
                  {label}
                  <textarea
                    readOnly
                    style={{ width: "100%" }}
                    rows={12}
                    value={i ? draft : current}
                  />
                </label>
              ))}
            </div>
          </>
        )}
        <button
          type="button"
          className="sr-primary"
          onClick={() => dialog.current?.close()}
        >
          Close comparison
        </button>
      </dialog>
    </>
  );
}
