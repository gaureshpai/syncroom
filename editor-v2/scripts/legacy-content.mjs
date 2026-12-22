import * as Y from "yjs";

function unsupported() {
  throw new Error("Unsupported legacy document content or formatting.");
}

// Validate UTF-8 at the V1 decoder boundary. Re-encoding the update for a
// byte comparison would reject legitimate title updates: Yjs can infer the
// parent key from a previous map item and omit its original flag on rewrite.
const utf8 = new TextDecoder("utf-8", { fatal: true, ignoreBOM: true });
class LegacyDecoder extends Y.UpdateDecoderV1 {
  readString() {
    return utf8.decode(this.readBuf());
  }
  readKey() {
    return this.readString();
  }
  readJSON() {
    return JSON.parse(this.readString());
  }
  readAny() {
    const start = this.restDecoder.pos;
    const value = super.readAny();
    if (typeof value === "string") {
      const encoder = new Y.UpdateEncoderV1();
      encoder.writeAny(value);
      if (
        !this.restDecoder.arr
          .subarray(start, this.restDecoder.pos)
          .equals(encoder.toUint8Array())
      )
        throw new Error();
    }
    return value;
  }
}
function replay(doc, encoded) {
  if (typeof encoded !== "string" || !encoded.length)
    throw new Error("Invalid legacy base64.");
  const bytes = Buffer.from(encoded, "base64");
  if (bytes.toString("base64") !== encoded)
    throw new Error("Invalid legacy base64.");
  try {
    const cursor = { arr: bytes, pos: 0 };
    Y.readUpdateV2(cursor, doc, null, new LegacyDecoder(cursor));
    if (cursor.pos !== bytes.length) throw new Error();
  } catch {
    throw new Error("Malformed or noncanonical legacy Yjs update.");
  }
}

function readLegacy(snapshot, updates) {
  if (!Array.isArray(updates))
    throw new TypeError("Expected a list of legacy updates.");
  const doc = new Y.Doc();
  const text = doc.getText("document");
  const metadata = doc.getMap("metadata");
  if (snapshot !== null) replay(doc, snapshot);
  for (const update of updates) replay(doc, update);
  if (doc.store.pendingStructs || doc.store.pendingDs)
    throw new Error("Missing legacy Yjs dependencies.");
  if (doc.share.size !== 2) unsupported();
  // Root types have no type tag on the wire. Check integrated items as well
  // as the public delta: a Map encoded under 'document' would look empty.
  for (const structs of doc.store.clients.values()) {
    for (const item of structs) {
      if (!(item instanceof Y.Item)) continue;
      if (item.parent === metadata) {
        if (item.parentSub !== "title") unsupported();
      } else if (
        item.parent !== text ||
        item.parentSub !== null ||
        !(
          item.content instanceof Y.ContentString ||
          item.content instanceof Y.ContentFormat ||
          item.content instanceof Y.ContentDeleted
        )
      )
        unsupported();
    }
  }
  const title = metadata.get("title");
  if (metadata.has("title") && typeof title !== "string") unsupported();
  return { title, delta: text.toDelta() };
}

export function legacyTitle(snapshot, updates) {
  return readLegacy(snapshot, updates).title;
}

function marks(attrs = {}) {
  const result = {};
  for (const [key, value] of Object.entries(attrs)) {
    if (
      ["bold", "italic", "underline", "strike", "code", "highlight"].includes(
        key,
      )
    ) {
      if (value === false) continue;
      if (
        value !== true &&
        !(
          value &&
          typeof value === "object" &&
          !Array.isArray(value) &&
          !Object.keys(value).length
        )
      )
        unsupported();
      result[key] = {};
    } else if (key === "link") {
      const href = typeof value === "string" ? value : value?.href;
      if (
        typeof href !== "string" ||
        !URL.canParse(href) ||
        !/^(https?:\/\/|mailto:)/i.test(href) ||
        (typeof value === "object" &&
          Object.keys(value).some((k) => k !== "href"))
      )
        unsupported();
      result.link = { href };
    } else if (
      key === "color" &&
      typeof value === "string" &&
      /^#(?:[a-f\d]{3}|[a-f\d]{6})$/i.test(value)
    ) {
      result.textStyle = { color: value };
    } else unsupported();
  }
  if (result.code && Object.keys(result).length > 1) unsupported();
  return result;
}

// Each editor paragraph owns a single XmlText with mark attributes per run.
// CRLF can straddle formatting boundaries, so remember a terminal CR.
function paragraphs(delta) {
  const lines = [[]];
  let afterCR = false;
  for (const { insert, attributes } of delta) {
    if (typeof insert !== "string") unsupported();
    const attrs = marks(attributes);
    const text = afterCR && insert.startsWith("\n") ? insert.slice(1) : insert;
    afterCR = insert.endsWith("\r");
    for (const [i, part] of text.split(/\r\n?|\n/).entries()) {
      if (i) lines.push([]);
      if (part) lines.at(-1).push({ insert: part, attributes: { ...attrs } });
    }
  }
  return lines.map((runs) => {
    const paragraph = new Y.XmlElement("paragraph");
    if (runs.length) {
      const text = new Y.XmlText();
      text.applyDelta(runs);
      paragraph.insert(0, [text]);
    }
    return paragraph;
  });
}

export function convertLegacy(snapshot, updates) {
  const { delta } = readLegacy(snapshot, updates);
  const doc = new Y.Doc();
  doc.getXmlFragment("content").insert(0, paragraphs(delta));
  const result = Y.encodeStateAsUpdate(doc);
  if (result.byteLength > 8000000)
    throw new Error("Converted document exceeds the 8 MB room limit.");
  return Buffer.from(result).toString("base64");
}
