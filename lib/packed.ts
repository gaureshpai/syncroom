// Vercel refuses request and response bodies over 4.5 MB, and base64 adds a
// third. Text shrinks to a fraction, so large documents travel compressed.
export const packAbove = 100_000;

export function encode(bytes: Uint8Array) {
  let s = "";
  for (let i = 0; i < bytes.length; i += 8192)
    s += String.fromCharCode(...bytes.subarray(i, i + 8192));
  return btoa(s);
}
export const decode = (s: string) =>
  Uint8Array.from(atob(s), (c) => c.charCodeAt(0));

async function through(
  bytes: Uint8Array<ArrayBuffer>,
  stream: CompressionStream | DecompressionStream,
) {
  return new Uint8Array(
    await new Response(
      new Blob([bytes]).stream().pipeThrough(stream),
    ).arrayBuffer(),
  );
}

/** Fields for a request or reply that carries document bytes. */
export async function pack<K extends string>(
  key: K,
  bytes: Uint8Array,
): Promise<Record<K, string> & { packed?: true }> {
  const small = bytes.length <= packAbove;
  const data = small
    ? bytes
    : await through(bytes.slice(), new CompressionStream("gzip"));
  return {
    [key]: encode(data),
    ...(small ? {} : { packed: true }),
  } as Record<K, string> & { packed?: true };
}

export async function unpack(text: string, packed: unknown) {
  const bytes = decode(text);
  return packed ? through(bytes, new DecompressionStream("gzip")) : bytes;
}
