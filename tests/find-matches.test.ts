import assert from "node:assert/strict";
import test from "node:test";
import {
  findDocumentMatches,
  MAX_DOCUMENT_MATCHES,
  nextDocumentMatch,
} from "../features/workspace/find-matches";

test("document search treats regex syntax literally and respects case", () => {
  const text = "[a.*] [A.*] $^?(){}+|\\";
  assert.deepEqual(findDocumentMatches(text, "[a.*]").matches, [
    { start: 0, end: 5 },
    { start: 6, end: 11 },
  ]);
  assert.deepEqual(findDocumentMatches(text, "[a.*]", true).matches, [
    { start: 0, end: 5 },
  ]);
  assert.deepEqual(findDocumentMatches(text, "$^?(){}+|\\").matches, [
    { start: 12, end: 22 },
  ]);
  assert.deepEqual(findDocumentMatches(text, "not present").matches, []);
});

test("Unicode folding returns exact original UTF-16 offsets without expanding dotted I", () => {
  const text = "İ 😀 NOTE note 𐐀𐐨";
  const matches = findDocumentMatches(text, "note").matches;
  assert.deepEqual(matches, [
    { start: 5, end: 9 },
    { start: 10, end: 14 },
  ]);
  for (const match of matches)
    assert.equal(text.slice(match.start, match.end).toLowerCase(), "note");
  assert.deepEqual(findDocumentMatches(text, "𐐨").matches, [
    { start: 15, end: 17 },
    { start: 17, end: 19 },
  ]);
  assert.deepEqual(findDocumentMatches(text, "i").matches, []);
});

test("empty queries, newlines and non-overlapping matches retain literal semantics", () => {
  assert.deepEqual(findDocumentMatches("anything", ""), {
    matches: [],
    truncated: false,
  });
  assert.deepEqual(findDocumentMatches("a\nb\na", "\n").matches, [
    { start: 1, end: 2 },
    { start: 3, end: 4 },
  ]);
  assert.deepEqual(findDocumentMatches("banana", "ana").matches, [
    { start: 1, end: 4 },
  ]);
});

test("match navigation wraps safely after the document changes", () => {
  assert.equal(nextDocumentMatch(2, 3, 1), 0);
  assert.equal(nextDocumentMatch(0, 3, -1), 2);
  assert.equal(nextDocumentMatch(9, 2, 1), 0);
  assert.equal(nextDocumentMatch(-5, 2, -1), 1);
  assert.equal(nextDocumentMatch(2, 0, 1), 0);
});

test("large result sets have an explicit bound without claiming an exact count", () => {
  const atLimit = findDocumentMatches("a".repeat(MAX_DOCUMENT_MATCHES), "a");
  assert.equal(atLimit.matches.length, MAX_DOCUMENT_MATCHES);
  assert.equal(atLimit.truncated, false);
  const beyondLimit = findDocumentMatches(
    "a".repeat(MAX_DOCUMENT_MATCHES + 1),
    "a",
  );
  assert.equal(beyondLimit.matches.length, MAX_DOCUMENT_MATCHES);
  assert.equal(beyondLimit.truncated, true);
});
