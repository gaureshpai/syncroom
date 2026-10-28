const EXPORT_TYPE = "text/plain;charset=utf-8";
const MAX_STEM_BYTES = 160;

function unsafeFilenameCharacter(character: string) {
  const code = character.codePointAt(0) ?? 0;
  return (
    code < 32 ||
    (code >= 127 && code <= 159) ||
    code === 0x061c ||
    code === 0x200e ||
    code === 0x200f ||
    (code >= 0x202a && code <= 0x202e) ||
    (code >= 0x2066 && code <= 0x2069) ||
    (code >= 0xd800 && code <= 0xdfff)
  );
}

export function textExportFilename(title: string): string {
  let stem = [...title.normalize("NFC")]
    .map((character) => (unsafeFilenameCharacter(character) ? "-" : character))
    .join("")
    .replace(/[<>:"/\\|?*]/g, "-")
    .trim()
    .replace(/\.txt$/i, "")
    .replace(/^[.\s]+|[.\s]+$/g, "");
  if (!stem) stem = "document";
  // Device names remain reserved on Windows even when followed by an extension.
  if (/^(con|prn|aux|nul|clock\$|com[1-9¹²³]|lpt[1-9¹²³])(?:\.|$)/i.test(stem))
    stem = `document-${stem}`;

  const encoder = new TextEncoder();
  let bytes = 0;
  let shortened = "";
  for (const character of stem) {
    const size = encoder.encode(character).byteLength;
    if (bytes + size > MAX_STEM_BYTES) break;
    shortened += character;
    bytes += size;
  }
  shortened = shortened.replace(/[.\s]+$/g, "");
  return `${shortened || "document"}.txt`;
}

export function createTextExport(title: string, content: string) {
  return {
    filename: textExportFilename(title),
    blob: new Blob([content], { type: EXPORT_TYPE }),
  };
}

// Call only from an explicit browser gesture. The file contains the current
// local text; exporting does not flush, acknowledge or mutate shared state.
export function downloadTextDocument(title: string, content: string): void {
  if (typeof document === "undefined" || typeof window === "undefined")
    throw new Error("Document download requires a browser");
  const { filename, blob } = createTextExport(title, content);
  const link = document.createElement("a");
  const url = URL.createObjectURL(blob);
  link.href = url;
  link.download = filename;
  link.hidden = true;
  try {
    document.body.append(link);
    link.click();
  } finally {
    link.remove();
    // The download consumes the URL asynchronously. Do not revoke during click.
    window.setTimeout(() => URL.revokeObjectURL(url), 1000);
  }
}
