"use client";

import { LoadingScreen } from "./LoadingScreen";
import { useEffect, useState } from "react";
import * as Y from "yjs";
import { unpack } from "../lib/packed";

type Version = {
  id: string;
  name: string;
  title: string;
  author: string;
  createdAt: string;
};

// randomUUID requires a secure context. getRandomValues also works on LAN HTTP.
function operationId() {
  const bytes = crypto.getRandomValues(new Uint8Array(16));
  bytes[6] = (bytes[6] & 15) | 64;
  bytes[8] = (bytes[8] & 63) | 128;
  return Array.from(
    bytes,
    (b, i) =>
      ([4, 6, 8, 10].includes(i) ? "-" : "") + b.toString(16).padStart(2, "0"),
  ).join("");
}

function previewText(state: Uint8Array) {
  const doc = new Y.Doc();
  try {
    Y.applyUpdate(doc, state);
    function text(node: Y.XmlElement | Y.XmlText | Y.XmlHook): string {
      if (node instanceof Y.XmlText)
        return node
          .toDelta()
          .map((part: { insert: unknown }) =>
            typeof part.insert === "string" ? part.insert : "",
          )
          .join("");
      if (!(node instanceof Y.XmlElement)) return "";
      if (node.nodeName === "hardBreak") return "\n";
      return node
        .toArray()
        .map(text)
        .join(
          ["paragraph", "heading", "codeBlock"].includes(node.nodeName)
            ? ""
            : "\n",
        );
    }
    return doc.getXmlFragment("content").toArray().map(text).join("\n");
  } finally {
    doc.destroy();
  }
}

export default function VersionHistory({
  roomId,
  expectedActorId,
  saved,
  request,
  urlFor,
}: {
  roomId: string;
  expectedActorId: string;
  saved: boolean;
  request: <T>(action: string, data: object) => Promise<T>;
  urlFor: (id: string) => string;
}) {
  const [versions, setVersions] = useState<Version[]>([]);
  const [name, setName] = useState("");
  const [retry, setRetry] = useState("");
  const [preview, setPreview] = useState<{
    version: Version;
    text: string;
    requestId: string;
  }>();
  const [copy, setCopy] = useState("");
  const [busy, setBusy] = useState(true);
  const [error, setError] = useState("");
  const scope = { roomId, expectedActorId };
  useEffect(() => {
    let active = true;
    request<{ versions: Version[] }>("versions", { roomId, expectedActorId })
      .then((result) => {
        if (active) setVersions(result.versions);
      })
      .catch((e) => {
        if (active) setError(e.message);
      })
      .finally(() => {
        if (active) setBusy(false);
      });
    return () => {
      active = false;
    };
  }, [roomId, expectedActorId, request]);
  async function run(task: () => Promise<void>) {
    setBusy(true);
    setError("");
    try {
      await task();
    } catch (e) {
      setError(e instanceof Error ? e.message : "Request failed.");
    } finally {
      setBusy(false);
    }
  }
  return (
    <>
      <p>
        Save the latest server copy, including collaborators’ synced edits. Up
        to 50 versions per document.
      </p>
      <form
        onSubmit={(e) => {
          e.preventDefault();
          if (!saved || busy || !name.trim() || versions.length >= 50) return;
          void run(async () => {
            const versionId = retry || operationId();
            setRetry(versionId);
            await request("saveVersion", { ...scope, name, versionId });
            const list = await request<{ versions: Version[] }>(
              "versions",
              scope,
            );
            setVersions(list.versions);
            setName("");
            setRetry("");
            setPreview(undefined);
            setCopy("");
          });
        }}
      >
        <label>
          Version name
          <input
            value={name}
            required
            maxLength={80}
            disabled={busy}
            onChange={(e) => {
              setName(e.target.value);
              setRetry("");
            }}
          />
        </label>
        <button
          className="sr-primary"
          disabled={!saved || busy || !name.trim() || versions.length >= 50}
        >
          Save version
        </button>
        {!saved && <p>Wait for Saved before creating a version.</p>}
      </form>
      {error && <p role="alert">{error}</p>}
      {busy && <LoadingScreen size="inline" label="Working…" />}
      {preview && (
        <section>
          <h3>
            {preview.version.name} · {preview.version.title}
          </h3>
          <label>
            Text preview
            <textarea
              readOnly
              rows={7}
              style={{ width: "100%" }}
              value={preview.text}
            />
          </label>
          <p>
            Restore includes formatting and comments. The original stays
            unchanged. Sharing and attachments are excluded.
          </p>
          {copy ? (
            <a href={urlFor(copy)} target="_blank" rel="noreferrer">
              Open restored copy
            </a>
          ) : (
            <button
              disabled={busy}
              onClick={() =>
                void run(async () => {
                  const result = await request<{ roomId: string }>(
                    "restoreVersion",
                    {
                      ...scope,
                      versionId: preview.version.id,
                      requestId: preview.requestId,
                    },
                  );
                  setCopy(result.roomId);
                })
              }
            >
              Restore as private copy
            </button>
          )}
        </section>
      )}
      <h3>Saved versions ({versions.length})</h3>
      {versions.map((version) => (
        <p key={version.id}>
          <button
            disabled={busy}
            onClick={() =>
              void run(async () => {
                setCopy("");
                setPreview(undefined);
                const result = await request<{
                  state: string;
                  packed?: true;
                }>("previewVersion", { ...scope, versionId: version.id });
                setPreview({
                  version,
                  text: previewText(await unpack(result.state, result.packed)),
                  requestId: operationId(),
                });
              })
            }
          >
            {version.name}
          </button>{" "}
          <small>
            {version.author} · {new Date(version.createdAt).toLocaleString()}
          </small>
        </p>
      ))}
    </>
  );
}
