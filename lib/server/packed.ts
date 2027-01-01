import { gunzipSync, gzipSync } from "node:zlib";
import { packAbove } from "../packed";
import { type Input, RequestError } from "./auth";

/** The server half of lib/packed.ts. */
export function packed<K extends string>(key: K, bytes: Uint8Array) {
  const small = bytes.byteLength <= packAbove;
  const data = small ? Buffer.from(bytes) : gzipSync(bytes, { level: 4 });
  return {
    [key]: data.toString("base64"),
    ...(small ? {} : { packed: true }),
  } as Record<K, string> & { packed?: true };
}

/** Read base64 from a request, unpacking no more than the limit. */
export function unpacked(input: Input, key: string, limit: number) {
  const text = input[key];
  if (typeof text !== "string" || !text || text.length > limit * 1.4)
    throw new RequestError("Invalid " + key + ".");
  const bytes = Buffer.from(text, "base64");
  if (bytes.toString("base64") !== text)
    throw new RequestError("Invalid " + key + " encoding.");
  if (input.packed !== true) return bytes;
  try {
    return gunzipSync(bytes, { maxOutputLength: limit });
  } catch (error) {
    if ((error as { code?: string }).code === "ERR_BUFFER_TOO_LARGE")
      throw new RequestError("Document too large.", 413);
    throw new RequestError("Invalid " + key + " encoding.");
  }
}
