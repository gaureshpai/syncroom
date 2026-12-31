import { getSchema, type JSONContent } from "@tiptap/core";
import { prosemirrorToYXmlFragment } from "@tiptap/y-tiptap";
import * as Y from "yjs";
import { contentExtensions } from "../editor-extensions";
import { pack } from "../packed";
import { pictureLimit, pictureUrl } from "../pictures";
import { convertDocx, type Picture } from "./convert";
import { type Archive, DocxError, openZip } from "./zip";

const fileLimit = 200_000_000;
/** The server's limit for one document, without its pictures. */
const documentLimit = 8_000_000;
const tooLong =
  "This document is too long for Syncroom, even without its pictures. Split it into parts and upload each one.";
/** Long side in pixels when a picture has to be made smaller. */
const smaller = [2400, 1600, 1000];

type Options = {
  actorId: string;
  onStep: (step: string) => void;
  signal: AbortSignal;
};
export type Uploaded = { roomId: string; changes: string[] };

/** Something may be left in the person's documents, even after a cancel. */
const unfinished = (message: string) =>
  Object.assign(new DocxError(message), { unfinished: true });

async function call<T>(action: string, data: object, init: RequestInit = {}) {
  const response = await fetch("/api/local", {
    method: "POST",
    headers: { "Content-Type": "application/json" },
    body: JSON.stringify({ ...data, action }),
    ...init,
  });
  if (response.status === 413) throw new DocxError(tooLong);
  const result = await response.json().catch(() => ({}));
  // Nothing says whether the server finished.
  if (response.status >= 500 && !result.error) throw Error("No answer");
  if (!response.ok)
    throw new DocxError(result.error || "Could not save this document.");
  return result as T;
}

// randomUUID requires a secure context. getRandomValues also works on LAN HTTP.
function uuid() {
  const hex = Array.from(crypto.getRandomValues(new Uint8Array(16)), (b) =>
    b.toString(16).padStart(2, "0"),
  ).join("");
  return hex.replace(/^(.{8})(.{4})(.{4})(.{4})(.{12})$/, "$1-$2-$3-$4-$5");
}

/** Return the picture as it can be stored, or nothing if it cannot be read. */
async function prepare(archive: Archive, { path, type }: Picture) {
  const bytes = await archive.read(path, fileLimit).catch(() => null);
  if (!bytes?.length) return;
  const original = new Blob([bytes], { type });
  try {
    // Decoding also proves that a browser can show it.
    const image = await createImageBitmap(original);
    try {
      const { width, height } = image;
      const plain = type !== "image/bmp" && bytes.length <= pictureLimit;
      if (plain) return { data: original, width, height };
      for (const side of smaller) {
        const scale = Math.min(1, side / Math.max(width, height));
        const canvas = document.createElement("canvas");
        canvas.width = Math.max(1, Math.round(width * scale));
        canvas.height = Math.max(1, Math.round(height * scale));
        canvas
          .getContext("2d")
          ?.drawImage(image, 0, 0, canvas.width, canvas.height);
        // Photographs shrink further as JPEG, but only PNG keeps transparency.
        for (const to of type === "image/jpeg"
          ? ["image/jpeg"]
          : ["image/png", "image/jpeg"]) {
          const data = await new Promise<Blob | null>((resolve) =>
            canvas.toBlob(resolve, to, 0.85),
          );
          if (data && data.size <= pictureLimit) return { data, width, height };
        }
      }
    } finally {
      image.close();
    }
  } catch {
    // Damaged, or not what its name says.
  }
}

const extensions: Record<string, string> = {
  "image/png": "png",
  "image/jpeg": "jpg",
  "image/gif": "gif",
  "image/webp": "webp",
};

/** Swap placeholders for stored names and drop pictures that failed. */
function place(
  content: JSONContent[],
  keys: Map<string, { key: string; width: number; height: number }>,
) {
  for (let i = content.length - 1; i >= 0; i--) {
    const node = content[i];
    if (node.type === "image" && node.attrs) {
      const found = keys.get(node.attrs.file);
      if (!found) content.splice(i, 1);
      else {
        node.attrs.file = found.key;
        // Without a size the page would jump as each picture loads.
        if (!node.attrs.width || !node.attrs.height) {
          const scale = Math.min(1, 624 / found.width);
          node.attrs.width = Math.round(found.width * scale);
          node.attrs.height = Math.round(found.height * scale);
        }
      }
    } else if (node.content) {
      place(node.content, keys);
      if (!node.content.length) delete node.content;
    }
  }
}

/** Build the shared document, checked against what the editor accepts. */
export function buildState(content: JSONContent[]) {
  const node = getSchema(contentExtensions).nodeFromJSON({
    type: "doc",
    content,
  });
  node.check();
  const doc = new Y.Doc();
  try {
    prosemirrorToYXmlFragment(node, doc.getXmlFragment("content"));
    return Y.encodeStateAsUpdate(doc);
  } finally {
    doc.destroy();
  }
}

/** Read a .docx in this browser and open it as a new document.
 * The file itself never leaves the device, only its text and pictures. */
export async function uploadDocx(
  file: File,
  { actorId, onStep, signal }: Options,
): Promise<Uploaded> {
  if (!/\.docx$/i.test(file.name))
    throw new DocxError("Choose a Word document that ends in .docx.");
  if (file.size > fileLimit)
    throw new DocxError("Choose a Word document of up to 200 MB.");
  onStep("Reading the document…");
  const archive = await openZip(file);
  const { content, pictures, changes } = await convertDocx(
    archive,
    (done, total) =>
      onStep(`Reading the document… ${Math.floor((done / total) * 100)}%`),
    signal,
  );

  const keys = new Map<
    string,
    { key: string; width: number; height: number }
  >();
  const uploads: { key: string; path: string; type: string }[] = [];
  let checked = 0;
  for (const [path, picture] of pictures) {
    onStep(`Checking pictures… ${++checked} of ${pictures.size}`);
    const ready = await prepare(archive, picture);
    signal.throwIfAborted();
    const extension = ready && extensions[ready.data.type];
    if (!ready || !extension) {
      changes.push("Some pictures were damaged and were left out.");
      continue;
    }
    const key = uuid() + "-document-picture." + extension;
    keys.set(path, { key, width: ready.width, height: ready.height });
    // Keep only the name, so a document full of photographs fits in memory.
    uploads.push({ key, path, type: picture.type });
  }
  place(content, keys);

  onStep("Preparing the shared document…");
  // Let the step appear before the page is busy.
  await new Promise((resolve) => setTimeout(resolve, 30));
  const state = buildState(content);
  if (state.length > documentLimit) throw new DocxError(tooLong);
  signal.throwIfAborted();

  onStep("Creating the document…");
  const title =
    Array.from(file.name.replace(/\.docx$/i, "").trim())
      .slice(0, 120)
      .join("") || "Untitled document";
  const { room } = await call<{ room: { id: string } }>("create", {
    expectedActorId: actorId,
    title,
    ...(await pack("state", state)),
  }).catch((error) => {
    if (error instanceof DocxError) throw error;
    throw unfinished(
      `The connection was lost. If “${title}” is in your documents, delete it before trying again.`,
    );
  });
  // From here stopping would leave a document without its pictures, or one the
  // person has cancelled.
  const remove = (init?: RequestInit) =>
    call("delete", { expectedActorId: actorId, roomId: room.id }, init);
  const leaving = () => void remove({ keepalive: true }).catch(() => {});
  const warn = (event: BeforeUnloadEvent) => event.preventDefault();
  window.addEventListener("pagehide", leaving);
  window.addEventListener("beforeunload", warn);
  const failed = new AbortController();
  const stop = AbortSignal.any([signal, failed.signal]);
  try {
    signal.throwIfAborted();
    let sent = 0;
    const next = uploads.values();
    const total = uploads.length;
    if (total) onStep(`Saving pictures… 0 of ${total}`);
    async function worker() {
      for (const { key, path, type } of next) {
        const ready = await prepare(archive, { path, type });
        if (!ready) throw new DocxError("Could not read a picture again.");
        await send(room.id, key, ready.data, actorId, stop);
        onStep(`Saving pictures… ${++sent} of ${total}`);
      }
    }
    await Promise.all(Array.from({ length: 4 }, worker));
    signal.throwIfAborted();
  } catch (error) {
    failed.abort();
    onStep("Removing the unfinished document…");
    try {
      await remove();
    } catch {
      throw unfinished(
        `The upload stopped partway. Delete the document “${title}” before trying again.`,
      );
    }
    throw error;
  } finally {
    window.removeEventListener("pagehide", leaving);
    window.removeEventListener("beforeunload", warn);
  }
  return { roomId: room.id, changes: distinct(changes) };
}

const distinct = (values: string[]) => [...new Set(values)];

async function send(
  roomId: string,
  key: string,
  body: Blob,
  actorId: string,
  signal: AbortSignal,
) {
  for (let attempt = 1; ; attempt++) {
    signal.throwIfAborted();
    let status = 0;
    try {
      const response = await fetch(
        pictureUrl(roomId, key) + "&expectedActorId=" + actorId,
        { method: "POST", body, signal },
      );
      if (response.ok) return;
      status = response.status;
    } catch (error) {
      if (signal.aborted) throw error;
    }
    // A busy or unreachable server may recover. A refusal will not.
    if (attempt === 4 || (status >= 400 && status < 500 && status !== 429))
      throw new DocxError(
        "A picture could not be saved, so the document was not created. Try again.",
      );
    await new Promise((resolve) => setTimeout(resolve, 500 * 2 ** attempt));
  }
}
