import { useState, useEffect } from "react";

export function Files({
  roomId,
  actorId,
  writable,
}: {
  roomId: string;
  actorId: string;
  writable: boolean;
}) {
  const path =
    "/api/files?" + new URLSearchParams({ roomId, expectedActorId: actorId });
  const [keys, setKeys] = useState<string[]>([]);
  const [error, setError] = useState("");
  const [busy, setBusy] = useState(false);
  const [offset, setOffset] = useState(0);
  const [next, setNext] = useState<number | null>(null);
  const [loading, setLoading] = useState(false);
  const [attempt, retry] = useState(0);
  useEffect(() => {
    setLoading(true);
    setError("");
    let active = true;
    fetch(path + "&offset=" + offset, { cache: "no-store" })
      .then(async (response) => {
        if (!response.ok) throw Error();
        const data = await response.json();
        if (active) {
          setNext(data.nextOffset);
          setKeys((prev) => Array.from(new Set([...prev, ...data.keys])));
        }
      })
      .catch(() => {
        if (active) {
          setNext(offset);
          setError("Unable to list files.");
        }
      })
      .finally(() => {
        if (active) setLoading(false);
      });
    return () => {
      active = false;
    };
  }, [path, offset, attempt]);
  async function upload(file: File) {
    setBusy(true);
    setError("");
    try {
      if (file.size > 5242880) throw Error("Maximum file size is 5 MiB.");
      const response = await fetch(
        path + "&name=" + encodeURIComponent(file.name),
        { method: "POST", body: file },
      );
      if (response.status === 413)
        throw Error("File exceeds the hosting limit. Try a file under 4 MB.");
      const data = await response.json();
      if (!response.ok) throw Error(data.error);
      setKeys((old) => [data.key, ...old]);
    } catch (e) {
      setError(e instanceof Error ? e.message : "Upload failed.");
    } finally {
      setBusy(false);
    }
  }
  return (
    <section>
      <h3>Room files</h3>
      {writable && (
        <label>
          Upload a file (up to 5 MiB, 4 MB on Vercel)
          <input
            type="file"
            disabled={busy}
            onChange={(event) => {
              const file = event.target.files?.[0];
              event.target.value = "";
              if (file) void upload(file);
            }}
          />
        </label>
      )}
      {busy && <p>Uploading…</p>}
      {error && <p role="alert">{error}</p>}
      {keys.map((key) => (
        <p key={key}>
          <a href={path + "&key=" + encodeURIComponent(key)} download>
            {key.slice(37)}
          </a>
        </p>
      ))}
      {loading && <p>Loading files…</p>}
      {!loading && next !== null && (
        <button
          type="button"
          onClick={() =>
            next === offset ? retry((n) => n + 1) : setOffset(next)
          }
        >
          {next === offset ? "Retry listing" : "Load more files"}
        </button>
      )}
    </section>
  );
}
