/** A file the reader can explain to the person who chose it. */
export class DocxError extends Error {
  name = "DocxError";
}

const damaged = "This file is damaged or is not a Word document.";
const old =
  "This is an older .doc file or it is password protected. Save it in Word as .docx without a password, then upload it.";

type Entry = { method: number; size: number; at: number };
export type Archive = {
  has: (path: string) => boolean;
  /** Unpack one part. Stops as soon as it grows past the limit. */
  read: (path: string, limit: number) => Promise<Uint8Array<ArrayBuffer>>;
};

async function collect(
  stream: ReadableStream<Uint8Array>,
  limit: number,
): Promise<Uint8Array<ArrayBuffer>> {
  const reader = stream.getReader();
  const chunks: Uint8Array[] = [];
  let length = 0;
  while (true) {
    const { done, value } = await reader.read();
    if (done) break;
    length += value.length;
    if (length > limit) {
      await reader.cancel();
      throw new DocxError("This document is too large to open here.");
    }
    chunks.push(value);
  }
  const bytes = new Uint8Array(length);
  let at = 0;
  for (const chunk of chunks) {
    bytes.set(chunk, at);
    at += chunk.length;
  }
  return bytes;
}

/** Read the index of a .docx without loading the whole file into memory.
 * The sizes it declares are only hints, so unpacking counts real bytes. */
export async function openZip(file: Blob): Promise<Archive> {
  const view = async (from: number, to: number) =>
    new DataView(await file.slice(from, to).arrayBuffer());
  const head = await view(0, 4);
  if (head.byteLength === 4 && head.getUint32(0) === 0xd0cf11e0)
    throw new DocxError(old);
  if (head.byteLength < 4 || head.getUint32(0) !== 0x504b0304)
    throw new DocxError(damaged);
  // The index is at the end, before a comment of at most 65,535 bytes.
  const start = Math.max(0, file.size - 65557);
  const tail = await view(start, file.size);
  let end = tail.byteLength - 22;
  while (end >= 0 && tail.getUint32(end, true) !== 0x06054b50) end--;
  if (end < 0) throw new DocxError(damaged);
  const count = tail.getUint16(end + 10, true);
  const length = tail.getUint32(end + 12, true);
  const from = tail.getUint32(end + 16, true);
  const index = await view(from, from + length);
  if (index.byteLength !== length) throw new DocxError(damaged);
  const entries = new Map<string, Entry>();
  const utf8 = new TextDecoder();
  try {
    for (let i = 0, at = 0; i < count; i++) {
      if (index.getUint32(at, true) !== 0x02014b50) throw Error();
      const name = index.getUint16(at + 28, true);
      entries.set(utf8.decode(new Uint8Array(index.buffer, at + 46, name)), {
        method: index.getUint16(at + 10, true),
        size: index.getUint32(at + 20, true),
        at: index.getUint32(at + 42, true),
      });
      at +=
        46 +
        name +
        index.getUint16(at + 30, true) +
        index.getUint16(at + 32, true);
    }
  } catch {
    throw new DocxError(damaged);
  }
  return {
    has: (path) => entries.has(path),
    async read(path, limit) {
      const entry = entries.get(path);
      if (!entry) throw new DocxError(damaged);
      try {
        const local = await view(entry.at, entry.at + 30);
        if (local.getUint32(0, true) !== 0x04034b50) throw Error();
        const data =
          entry.at + 30 + local.getUint16(26, true) + local.getUint16(28, true);
        const packed = file.slice(data, data + entry.size).stream();
        if (entry.method === 0) return await collect(packed, limit);
        if (entry.method !== 8) throw Error();
        return await collect(
          packed.pipeThrough(new DecompressionStream("deflate-raw")),
          limit,
        );
      } catch (error) {
        throw error instanceof DocxError ? error : new DocxError(damaged);
      }
    },
  };
}
