export type DocumentMatch = { start: number; end: number };
export const MAX_DOCUMENT_MATCHES = 10000;

/** Literal, non-overlapping matches, expressed in textarea UTF-16 offsets. */
export function findDocumentMatches(
  content: string,
  query: string,
  matchCase = false,
): { matches: DocumentMatch[]; truncated: boolean } {
  if (!query) return { matches: [], truncated: false };
  const literal = query.replace(/[.*+?^${}()|[\]\\]/g, "\\$&");
  // Unicode-aware simple case folding preserves offsets in the original text.
  // Lowercasing the entire string could expand characters and corrupt offsets.
  const pattern = new RegExp(literal, matchCase ? "gu" : "giu");
  const matches: DocumentMatch[] = [];
  let match = pattern.exec(content);
  while (match !== null) {
    if (matches.length === MAX_DOCUMENT_MATCHES)
      return { matches, truncated: true };
    matches.push({ start: match.index, end: match.index + match[0].length });
    match = pattern.exec(content);
  }
  return { matches, truncated: false };
}

export function nextDocumentMatch(
  current: number,
  count: number,
  direction: 1 | -1,
) {
  if (count <= 0) return 0;
  const clamped = Math.min(Math.max(current, 0), count - 1);
  return (clamped + direction + count) % count;
}
