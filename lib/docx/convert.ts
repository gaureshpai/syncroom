import type { JSONContent } from "@tiptap/core";
import { readNumbering } from "./numbering";
import { type Block, type Run, readStyles } from "./styles";
import { all, attr, child, on } from "./xml";
import { type Archive, DocxError } from "./zip";

/** What the editor shows when a mark is absent. See components/editor.css. */
const plainFont = "Arial, sans-serif";
const plainSize = [11, 24, 18, 15, 13, 12, 11];
/** Width between the margins of the editor page, in pixels. */
const pageWidth = 624;
const partLimit = 200_000_000;

export type Picture = { path: string; type: string };
export type Converted = {
  content: JSONContent[];
  /** Pictures by the placeholder used in the content. */
  pictures: Map<string, Picture>;
  /** What the document had that the editor cannot show. */
  changes: string[];
};

const pictureTypes: Record<string, string> = {
  png: "image/png",
  jpg: "image/jpeg",
  jpeg: "image/jpeg",
  gif: "image/gif",
  webp: "image/webp",
  bmp: "image/bmp",
};
const orderedTypes: Record<string, string> = {
  lowerLetter: "a",
  upperLetter: "A",
  lowerRoman: "i",
  upperRoman: "I",
};
const link = /^(https?:\/\/|mailto:)/i;
const wide = "A table in this document is too big to open here.";
const pause = () => new Promise((resolve) => setTimeout(resolve));

type Relation = { target: string; external: boolean };
type Mark = NonNullable<JSONContent["marks"]>[number];

/** Resolve a target such as ../media/a.png against the part that names it. */
function resolvePath(part: string, target: string) {
  if (target.startsWith("/")) return target.slice(1);
  const path = part.split("/").slice(0, -1);
  for (const step of target.split("/")) {
    if (step === "..") path.pop();
    else if (step !== ".") path.push(step);
  }
  return path.join("/");
}

export async function convertDocx(
  archive: Archive,
  progress: (done: number, total: number) => void = () => {},
  signal?: AbortSignal,
): Promise<Converted> {
  async function xml(path: string | undefined) {
    if (!path || !archive.has(path)) return null;
    const bytes = await archive.read(path, partLimit);
    const utf16 = bytes[0] === 0xff || bytes[0] === 0xfe;
    const text = new TextDecoder(
      utf16 ? (bytes[0] === 0xff ? "utf-16le" : "utf-16be") : "utf-8",
    ).decode(bytes);
    // Word never writes a DTD. Refusing one rules out entity expansion.
    if (/<!DOCTYPE/i.test(text.slice(0, 2000)))
      throw new DocxError("This file is damaged or is not a Word document.");
    const doc = new DOMParser().parseFromString(text, "application/xml");
    if (doc.getElementsByTagName("parsererror").length)
      throw new DocxError("This file is damaged or is not a Word document.");
    return doc;
  }
  async function relations(part: string) {
    const at = part.lastIndexOf("/") + 1;
    const doc = await xml(
      part.slice(0, at) + "_rels/" + part.slice(at) + ".rels",
    );
    const byId = new Map<string, Relation>();
    const byType = new Map<string, string>();
    for (const el of doc ? all(doc, "Relationship") : []) {
      const external = el.getAttribute("TargetMode") === "External";
      const raw = el.getAttribute("Target") ?? "";
      const target = external ? raw : resolvePath(part, raw);
      byId.set(el.getAttribute("Id") ?? "", { target, external });
      const type = (el.getAttribute("Type") ?? "").split("/").pop() ?? "";
      if (!external && !byType.has(type)) byType.set(type, target);
    }
    return { byId, byType };
  }

  const main = (await relations("")).byType.get("officeDocument");
  const source = await xml(main);
  const body = source && all(source, "body")[0];
  if (!main || !body)
    throw new DocxError("This file is damaged or is not a Word document.");
  const rels = await relations(main);
  const part = (type: string) => xml(rels.byType.get(type));
  const styles = readStyles(
    await part("styles"),
    await part("theme"),
    await part("fontTable"),
  );
  const count = readNumbering(await part("numbering"));
  const notes: Record<string, Map<string, Element>> = {};
  const noteLinks: Record<string, Map<string, Relation>> = {};
  for (const kind of ["footnote", "endnote"]) {
    const doc = await part(kind + "s");
    notes[kind] = new Map(
      (doc ? all(doc, kind) : []).map((el) => [attr(el, "id") ?? "", el]),
    );
    const path = rels.byType.get(kind + "s");
    if (doc && path) noteLinks[kind] = (await relations(path)).byId;
  }

  const changes = new Set<string>();
  const pictures = new Map<string, Picture>();
  let links = rels.byId;
  const cited: { kind: string; id: string }[] = [];
  /** Open fields, outermost first. They can span paragraphs. */
  const fields: { code: string; link?: string; result: boolean }[] = [];

  function marksOf(run: Run, level: number, href?: string): Mark[] {
    const marks: Mark[] = [];
    // Links and headings already look like this in the editor.
    if (run.bold && !level) marks.push({ type: "bold" });
    if (run.italic) marks.push({ type: "italic" });
    if (run.underline && !href) marks.push({ type: "underline" });
    if (run.strike) marks.push({ type: "strike" });
    if (run.highlight) marks.push({ type: "highlight" });
    const attrs = {
      fontFamily: run.font && run.font !== plainFont ? run.font : null,
      fontSize:
        run.size && run.size !== plainSize[level] ? run.size + "pt" : null,
      color: (!href && run.color) || null,
    };
    if (attrs.fontFamily || attrs.fontSize || attrs.color)
      marks.push({ type: "textStyle", attrs });
    if (href) marks.push({ type: "link", attrs: { href } });
    return marks;
  }

  function picture(id: string | null, size: [number, number], alt: string) {
    const target = id ? links.get(id) : undefined;
    if (!target || target.external || !archive.has(target.target)) {
      changes.add("Pictures linked from elsewhere were left out.");
      return;
    }
    const type =
      pictureTypes[target.target.split(".").pop()?.toLowerCase() ?? ""];
    if (!type) {
      changes.add(
        "Pictures in formats browsers can’t show, such as EMF, WMF and TIFF, were left out.",
      );
      return;
    }
    let [width, height] = size.map((n) => (n > 0 ? n : 0));
    if (width > pageWidth) {
      height *= pageWidth / width;
      width = pageWidth;
    }
    pictures.set(target.target, { path: target.target, type });
    return {
      type: "image",
      attrs: {
        file: target.target,
        alt: alt.slice(0, 500) || null,
        width: Math.round(width) || null,
        height: Math.round(height) || null,
      },
    };
  }

  /** Text and pictures of one paragraph. Text boxes come out separately. */
  function inline(
    parent: Element,
    base: Run,
    level: number,
    out: JSONContent[],
    boxes: Element[],
    href?: string,
  ) {
    let keyed = "";
    function push(text: string, run: Run, target?: string) {
      if (!text) return;
      const marks = marksOf(run, level, target);
      const key = JSON.stringify(marks);
      const last = out[out.length - 1];
      // Word splits text for its own bookkeeping. Join what looks the same.
      if (last?.type === "text" && keyed === key) last.text += text;
      else out.push({ type: "text", text, ...(marks.length ? { marks } : {}) });
      keyed = key;
    }
    function graphic(el: Element) {
      const blip = all(el, "blip")[0];
      const box = all(el, "txbxContent")[0];
      if (blip) {
        const extent = all(el, "extent")[0];
        const image = picture(
          attr(blip, "embed"),
          [
            Number(attr(extent, "cx")) / 9525,
            Number(attr(extent, "cy")) / 9525,
          ],
          attr(all(el, "docPr")[0], "descr") ?? "",
        );
        if (image) out.push(image);
      }
      if (box) {
        boxes.push(box);
        changes.add("Text boxes became normal paragraphs.");
      }
      if (!blip && !box)
        changes.add("Charts, SmartArt and drawn shapes were left out.");
    }
    function legacy(el: Element) {
      const data = all(el, "imagedata")[0];
      const box = all(el, "txbxContent")[0];
      if (data) {
        const style = data.parentElement?.getAttribute("style") ?? "";
        const points = (name: string) =>
          (Number(
            new RegExp("(?:^|;)\\s*" + name + ":([\\d.]+)pt").exec(style)?.[1],
          ) || 0) *
          (4 / 3);
        const image = picture(
          attr(data, "id"),
          [points("width"), points("height")],
          "",
        );
        if (image) out.push(image);
      }
      if (box) boxes.push(box);
      if (el.localName === "object")
        changes.add("Embedded files are shown as pictures only.");
    }
    function runOf(el: Element) {
      const props = child(el, "rPr");
      const own = props
        ? {
            ...base,
            ...styles.style(attr(child(props, "rStyle"), "val")).run,
            ...styles.run(props),
          }
        : base;
      if (own.hidden) return;
      const target = href ?? fields.findLast((f) => f.result && f.link)?.link;
      for (let c = el.firstElementChild; c; c = c.nextElementSibling) {
        switch (c.localName) {
          case "t": {
            const text = c.textContent ?? "";
            push(own.caps ? text.toUpperCase() : text, own, target);
            break;
          }
          case "tab":
            push("\t", own, target);
            break;
          case "noBreakHyphen":
            push("\u2011", own, target);
            break;
          case "br":
          case "cr":
            // The editor is one flowing page, so page breaks have no meaning.
            if (attr(c, "type") === "page" || attr(c, "type") === "column")
              changes.add("Page breaks and columns were left out.");
            else out.push({ type: "hardBreak" });
            break;
          case "fldChar": {
            const type = attr(c, "fldCharType");
            if (type === "begin") fields.push({ code: "", result: false });
            else if (type === "end") fields.pop();
            else {
              const field = fields[fields.length - 1];
              if (field) {
                field.result = true;
                const url = /^\s*HYPERLINK\s+"([^"]+)"/i.exec(field.code)?.[1];
                if (url && link.test(url)) field.link = url;
              }
            }
            break;
          }
          case "instrText": {
            const field = fields[fields.length - 1];
            if (field && field.code.length < 5000)
              field.code += c.textContent ?? "";
            break;
          }
          case "footnoteReference":
          case "endnoteReference": {
            const kind = c.localName.replace("Reference", "");
            const id = attr(c, "id") ?? "";
            if (!notes[kind].has(id)) break;
            cited.push({ kind, id });
            push("[" + cited.length + "]", own, target);
            changes.add("Footnotes moved to the end of the document.");
            break;
          }
          case "drawing":
            graphic(c);
            break;
          case "pict":
          case "object":
            legacy(c);
            break;
          case "AlternateContent": {
            const choice = child(c, "Choice") ?? child(c, "Fallback");
            for (const d of choice ? all(choice, "drawing") : []) graphic(d);
            break;
          }
          case "commentReference":
            changes.add("Word comments were left out.");
        }
      }
    }
    for (let c = parent.firstElementChild; c; c = c.nextElementSibling) {
      switch (c.localName) {
        case "r":
          runOf(c);
          break;
        case "hyperlink": {
          const id = Array.from(c.attributes).find(
            (a) => a.localName === "id",
          )?.value;
          const url = id ? links.get(id)?.target : undefined;
          inline(
            c,
            base,
            level,
            out,
            boxes,
            url && link.test(url) ? url : href,
          );
          keyed = "";
          break;
        }
        case "del":
        case "moveFrom":
          changes.add("Tracked changes were accepted.");
          break;
        case "ins":
        case "moveTo":
          changes.add("Tracked changes were accepted.");
          inline(c, base, level, out, boxes, href);
          keyed = "";
          break;
        case "oMath":
        case "oMathPara":
          changes.add("Equations became plain text.");
          push(
            all(c, "t")
              .map((t) => t.textContent)
              .join(""),
            base,
            href,
          );
          break;
        case "sdt":
        case "sdtContent":
        case "smartTag":
        case "customXml":
        case "fldSimple":
          inline(c, base, level, out, boxes, href);
          keyed = "";
      }
    }
  }

  /** Collect blocks in order, folding list paragraphs into nested lists. */
  function builder() {
    const content: JSONContent[] = [];
    const open: { list: JSONContent; level: number; key: string }[] = [];
    let last: { block: JSONContent; style: string; props: Block } | undefined;
    return {
      content,
      add(block: JSONContent) {
        open.length = 0;
        last = undefined;
        content.push(block);
      },
      paragraph(
        block: JSONContent,
        style: string,
        props: Block,
        item?: { level: number; key: string; list: JSONContent },
      ) {
        // The editor stores one gap, below. Word shows the larger of the two.
        const joined =
          last?.style === style && (last.props.contextual || props.contextual);
        if (last?.block.attrs && (joined || props.before)) {
          const gap = joined
            ? 0
            : Math.max(last.props.after ?? 0, props.before ?? 0);
          last.block.attrs.space = gap || null;
        }
        last = { block, style, props };
        if (!item) {
          open.length = 0;
          content.push(block);
          return;
        }
        while (open.length && open[open.length - 1].level > item.level)
          open.pop();
        const top = open[open.length - 1];
        if (top?.level === item.level && top.key !== item.key) open.pop();
        let current = open[open.length - 1];
        if (!current || current.level < item.level) {
          const siblings =
            (current?.list.content?.at(-1)?.content as JSONContent[]) ??
            content;
          current = { list: item.list, level: item.level, key: item.key };
          siblings.push(current.list);
          open.push(current);
        }
        current.list.content?.push({ type: "listItem", content: [block] });
      },
    };
  }
  type Builder = ReturnType<typeof builder>;

  function paragraph(el: Element, to: Builder, lead = "") {
    const props = child(el, "pPr");
    const named = styles.style(
      attr(child(props, "pStyle"), "val") ?? styles.defaults.paragraph,
    );
    const own = styles.block(props);
    const block: Block = { ...styles.root.block, ...named.block, ...own };
    const heading = /^heading ([1-6])$/.exec(named.name);
    const level = heading
      ? Number(heading[1])
      : named.name === "title"
        ? 1
        : block.outline !== undefined && block.outline < 6
          ? block.outline + 1
          : 0;
    const number =
      block.numId && block.numId !== "0"
        ? count(block.numId, block.level)
        : undefined;
    const run = { ...styles.root.run, ...named.run };
    const content: JSONContent[] = [];
    const boxes: Element[] = [];
    // A list item cannot start with a heading, so keep the number as text.
    const written = number && !number.bullet && (level || !number.simple);
    const label = written && number.label ? number.label + " " : "";
    if (label && !level)
      changes.add("Numbers such as 1.1 became part of the text.");
    if (lead + label)
      content.push({
        type: "text",
        text: lead + label,
        ...(marksOf(run, level).length ? { marks: marksOf(run, level) } : {}),
      });
    inline(el, run, level, content, boxes);
    if (fields.length && !fields[fields.length - 1].result) fields.pop();
    const align = block.align && block.align !== "left" ? block.align : null;
    const indent =
      !level && (!number || written) && block.indent && block.indent > 0
        ? Math.min(400, Math.round(block.indent))
        : null;
    const node: JSONContent = {
      type: level ? "heading" : "paragraph",
      attrs: {
        ...(level ? { level } : {}),
        textAlign: align,
        space: level ? null : block.after || null,
        ...(level ? {} : { indent }),
      },
      ...(content.length ? { content } : {}),
    };
    if (level) to.paragraph(node, named.name, {});
    else
      to.paragraph(
        node,
        named.name,
        block,
        number && !level && !written
          ? {
              level: block.level ?? 0,
              key: block.numId + (number.bullet ? "b" : number.format),
              list: number.bullet
                ? { type: "bulletList", content: [] }
                : {
                    type: "orderedList",
                    attrs: {
                      start: number.value,
                      type: orderedTypes[number.format] ?? null,
                    },
                    content: [],
                  },
            }
          : undefined,
      );
    for (const box of boxes) blocks(box, to);
  }

  type Cell = {
    node: JSONContent;
    row: number;
    at: number;
    span: number;
    rows: number;
  };
  const empty = (width?: number): JSONContent => ({
    type: "tableCell",
    attrs: { colspan: 1, rowspan: 1, colwidth: width ? [width] : null },
    content: [{ type: "paragraph" }],
  });
  function table(el: Element, to: Builder) {
    const widths = Array.from(child(el, "tblGrid")?.children ?? [])
      .filter((c) => c.localName === "gridCol")
      .map((c) => Math.max(0, Number(attr(c, "w")) || 0) / 15);
    const rows: Element[] = [];
    (function find(parent: Element) {
      for (let c = parent.firstElementChild; c; c = c.nextElementSibling) {
        if (c.localName === "tr") rows.push(c);
        else if (
          ["sdt", "sdtContent", "customXml", "ins"].includes(c.localName)
        )
          find(c);
      }
    })(el);
    const grid: (Cell | undefined)[][] = rows.map(() => []);
    rows.forEach((row, r) => {
      const props = child(row, "trPr");
      const header = on(child(props, "tblHeader"));
      let at = Number(attr(child(props, "gridBefore"), "val")) || 0;
      const cells: Element[] = [];
      (function find(parent: Element) {
        for (let c = parent.firstElementChild; c; c = c.nextElementSibling) {
          if (c.localName === "tc") cells.push(c);
          else if (["sdt", "sdtContent", "customXml"].includes(c.localName))
            find(c);
        }
      })(row);
      for (const tc of cells) {
        const cell = child(tc, "tcPr");
        // Word stops at 63 columns.
        if (at > 1000) throw new DocxError(wide);
        const span = Math.min(
          200,
          Math.max(1, Number(attr(child(cell, "gridSpan"), "val")) || 1),
        );
        const merge = child(cell, "vMerge");
        const above = r ? grid[r - 1][at] : undefined;
        if (
          merge &&
          attr(merge, "val") !== "restart" &&
          above?.at === at &&
          above.span === span
        ) {
          above.rows++;
          for (let i = 0; i < span; i++) grid[r][at + i] = above;
        } else {
          const inner = builder();
          blocks(tc, inner);
          const fill = attr(child(cell, "shd"), "fill");
          const placed: Cell = {
            row: r,
            at,
            span,
            rows: 1,
            node: {
              type: header ? "tableHeader" : "tableCell",
              attrs: {
                background:
                  fill && /^[\da-f]{6}$/i.test(fill) && !/^f{6}$/i.test(fill)
                    ? "#" + fill.toLowerCase()
                    : null,
              },
              content: inner.content.length
                ? inner.content
                : [{ type: "paragraph" }],
            },
          };
          for (let i = 0; i < span; i++) grid[r][at + i] = placed;
        }
        at += span;
      }
    });
    const columns = Math.max(0, ...grid.map((row) => row.length));
    if (!columns) return;
    if (columns * rows.length > 500_000) throw new DocxError(wide);
    const total = widths.reduce((sum, w) => sum + w, 0);
    const scale = total > pageWidth ? pageWidth / total : 1;
    const sized =
      widths.length === columns && widths.every((w) => w > 0)
        ? widths.map((w) => Math.max(25, Math.round(w * scale)))
        : [];
    to.add({
      type: "table",
      content: grid.map((row, r) => ({
        type: "tableRow",
        content: Array.from({ length: columns }, (_, c) => {
          const cell = row[c];
          // Rows of uneven length would be repaired by every open editor.
          if (!cell) return empty(sized[c]);
          if (cell.row !== r || cell.at !== c) return null;
          return {
            ...cell.node,
            attrs: {
              ...cell.node.attrs,
              colspan: cell.span,
              rowspan: cell.rows,
              colwidth: sized.length ? sized.slice(c, c + cell.span) : null,
            },
          };
        }).filter((cell) => cell !== null),
      })),
    });
  }

  function block(el: Element, to: Builder) {
    switch (el.localName) {
      case "p":
        paragraph(el, to);
        break;
      case "tbl":
        table(el, to);
        break;
      case "sdt":
        for (const c of el.children)
          if (c.localName === "sdtContent") blocks(c, to);
        break;
      case "ins":
      case "moveTo":
      case "customXml":
        blocks(el, to);
        break;
      case "altChunk":
        changes.add("Content embedded from other files was left out.");
        break;
      case "sectPr":
        break;
    }
  }
  function blocks(parent: Element, to: Builder) {
    for (let c = parent.firstElementChild; c; c = c.nextElementSibling)
      block(c, to);
  }

  const result = builder();
  const total = body.childElementCount;
  let done = 0;
  for (let c = body.firstElementChild; c; c = c.nextElementSibling) {
    block(c, result);
    if (++done % 400 === 0) {
      progress(done, total);
      // Let the page paint, and notice when the person cancels.
      await pause();
      signal?.throwIfAborted();
    }
  }
  // Notes can cite further notes, so read the length again each time.
  for (let i = 0; i < cited.length && i < 20_000; i++) {
    const { kind, id } = cited[i];
    links = noteLinks[kind] ?? rels.byId;
    let lead = "[" + (i + 1) + "] ";
    for (const c of notes[kind].get(id)?.children ?? []) {
      if (c.localName === "p") paragraph(c, result, lead);
      else block(c, result);
      lead = "";
    }
  }
  if (
    all(body, "headerReference").length ||
    all(body, "footerReference").length
  )
    changes.add("Headers, footers and page numbers were left out.");
  if (!result.content.length) result.content.push({ type: "paragraph" });
  return { content: result.content, pictures, changes: [...changes] };
}
