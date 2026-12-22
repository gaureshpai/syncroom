import assert from "node:assert/strict";
import { test } from "node:test";
import { yXmlFragmentToProsemirrorJSON } from "@tiptap/y-tiptap";
import * as Y from "yjs";
import { convertLegacy, legacyTitle } from "./legacy-content.mjs";

const encode = (bytes) => Buffer.from(bytes).toString("base64");
const snapshot = (doc) => encode(Y.encodeStateAsUpdate(doc));
function paragraphs(state, updates = []) {
  const result = convertLegacy(state, updates);
  const bytes = Buffer.from(result, "base64");
  assert.equal(encode(bytes), result);
  const target = new Y.Doc();
  Y.applyUpdate(target, bytes);
  const fragment = target.getXmlFragment("content");
  assert.deepEqual([...target.share.keys()], ["content"]);
  const { content } = yXmlFragmentToProsemirrorJSON(fragment);
  assert.ok(content.every((p) => p.type === "paragraph"));
  return content.map((p) => p.content ?? []);
}

test("blank documents, exact title, Unicode, tabs, blank and trailing lines", () => {
  assert.deepEqual(paragraphs(null), [[]]);
  assert.equal(legacyTitle(null, []), undefined);
  const doc = new Y.Doc();
  const title = "  Draft 📝  ";
  doc.getMap("metadata").set("title", title);
  doc.getText("document").insert(0, " \tA👩‍💻  नमस्ते e\u0301\r\n\nRTL שלום\r");
  assert.equal(legacyTitle(snapshot(doc), []), title);
  assert.deepEqual(
    paragraphs(snapshot(doc)).map((p) => p.map((run) => run.text).join("")),
    [" \tA👩‍💻  नमस्ते e\u0301", "", "RTL שלום", ""],
  );
});

test("out-of-order updates, retries and deletes after snapshot", () => {
  const doc = new Y.Doc();
  const text = doc.getText("document");
  text.insert(0, "Start");
  const state = snapshot(doc);
  const updates = [];
  doc.on("update", (u) => updates.push(encode(u)));
  text.insert(5, " End");
  text.delete(0, 1);
  doc.getMap("metadata").set("title", "New title");
  assert.throws(() => convertLegacy(null, [updates[0]]), /dependencies/);
  assert.throws(() => convertLegacy(null, [updates[1]]), /dependencies/);
  const log = [...updates].reverse().concat(updates);
  assert.equal(legacyTitle(state, log), "New title");
  assert.equal(paragraphs(state, log)[0][0].text, "tart End");
});

test("marks span lines and CRLF split between runs is one break", () => {
  const doc = new Y.Doc();
  doc
    .getText("document")
    .applyDelta([
      { insert: "A\nB\r", attributes: { bold: true } },
      { insert: "\nC", attributes: { italic: true } },
      { insert: "D", attributes: { link: "https://example.org" } },
      { insert: "E", attributes: { color: "#fed" } },
      { insert: " F" },
    ]);
  const lines = paragraphs(snapshot(doc));
  assert.equal(lines.length, 3);
  assert.deepEqual(
    lines.map((p) => p[0].marks[0].type),
    ["bold", "bold", "italic"],
  );
  assert.equal(lines[2][1].marks[0].attrs.href, "https://example.org");
  assert.equal(lines[2][2].marks[0].attrs.color, "#fed");
  assert.equal(lines[2][3].marks, undefined);
});

test("reject malformed bytes, unknown roots, embeds, shadow maps and unsupported marks", () => {
  for (const invalid of ["", "!!!!", "AAA=\n", "AA==", "AAAA"])
    assert.throws(() => convertLegacy(invalid, []));
  for (const fill of [
    (d) => d.getMap("metadata").set("owner", "Bob"),
    (d) => d.getMap("metadata").set("title", 9),
    (d) => d.getMap("document").set("hidden", "data"),
    (d) => d.getText("other").insert(0, "unexpected"),
    (d) => d.getText("document").insertEmbed(0, { image: "photo" }),
    (d) => d.getText("document").insert(0, "A", { unsupported: true }),
    (d) =>
      d.getText("document").insert(0, "A", { link: "javascript:alert(1)" }),
  ]) {
    const doc = new Y.Doc();
    fill(doc);
    assert.throws(() => convertLegacy(snapshot(doc), []), /Unsupported/);
  }
});

test("two concurrent writers replay from updates alone and preserve a renamed title", () => {
  const left = new Y.Doc(),
    right = new Y.Doc();
  const baseline = left.getText("document");
  baseline.insert(0, "Draft");
  left.getMap("metadata").set("title", "First");
  const first = Y.encodeStateAsUpdate(left);
  Y.applyUpdate(right, first);
  const vector = Y.encodeStateVector(left);
  baseline.insert(5, " 🔍");
  const other = right.getText("document");
  other.insert(0, "Notes: ");
  right.getMap("metadata").set("title", "Final");
  const updates = [
    Y.encodeStateAsUpdate(right, vector),
    Y.encodeStateAsUpdate(left, vector),
    first,
  ].map(encode);
  assert.equal(legacyTitle(null, updates), "Final");
  assert.equal(paragraphs(null, updates)[0][0].text, "Notes: Draft 🔍");
});

test("invalid UTF-8 fails instead of silently substituting replacement characters", () => {
  for (const field of ["document", "metadata"]) {
    const source = new Y.Doc();
    if (field === "document") source.getText(field).insert(0, "ZZZZ");
    else source.getMap(field).set("title", "ZZZZ");
    const bytes = Buffer.from(Y.encodeStateAsUpdate(source));
    const offset = bytes.indexOf("ZZZZ");
    assert.notEqual(offset, -1);
    bytes[offset] = 255;
    assert.throws(() => convertLegacy(encode(bytes), []), /Malformed/);
  }
});
