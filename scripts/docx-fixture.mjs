// Write .docx files for tests, from a feature sample to a thousand pages.
// Run directly to save one: node scripts/docx-fixture.mjs 1000 large.docx
import { writeFileSync } from "node:fs";
import { crc32, deflateRawSync, deflateSync } from "node:zlib";

/** A zip archive of named parts. */
export function zip(parts) {
  const files = [];
  const index = [];
  let at = 0;
  for (const [name, content] of Object.entries(parts)) {
    const data = Buffer.from(content);
    const packed = deflateRawSync(data);
    const path = Buffer.from(name);
    const common = Buffer.alloc(26);
    common.writeUInt16LE(20, 0);
    common.writeUInt16LE(8, 4);
    common.writeUInt32LE(0x5c210000, 6);
    common.writeUInt32LE(crc32(data), 10);
    common.writeUInt32LE(packed.length, 14);
    common.writeUInt32LE(data.length, 18);
    common.writeUInt16LE(path.length, 22);
    const place = Buffer.alloc(14);
    place.writeUInt32LE(at, 10);
    files.push(Buffer.from("PK\x03\x04"), common, path, packed);
    index.push(Buffer.from("PK\x01\x02\x14\x00"), common, place, path);
    at += 30 + path.length + packed.length;
  }
  const directory = Buffer.concat(index);
  const end = Buffer.alloc(22);
  end.write("PK\x05\x06", "latin1");
  end.writeUInt16LE(files.length / 4, 8);
  end.writeUInt16LE(files.length / 4, 10);
  end.writeUInt32LE(directory.length, 12);
  end.writeUInt32LE(at, 16);
  return Buffer.concat([...files, directory, end]);
}

/** Repeatable random numbers, so every run tests the same file. */
export function random(seed) {
  let state = seed;
  return () => {
    state = (state + 0x6d2b79f5) | 0;
    let t = Math.imul(state ^ (state >>> 15), 1 | state);
    t = (t + Math.imul(t ^ (t >>> 7), 61 | t)) ^ t;
    return ((t ^ (t >>> 14)) >>> 0) / 4294967296;
  };
}

/** A grainy gradient, which compresses about as badly as a photograph. */
export function png(width, height, seed, grain = 24) {
  const next = random(seed);
  const [r, g, b] = [next(), next(), next()].map((n) => 60 + n * 150);
  const rows = Buffer.alloc((width * 3 + 1) * height);
  for (let y = 0, i = 0; y < height; y++) {
    rows[i++] = 0;
    for (let x = 0; x < width; x++) {
      const light = (x / width) * 40 - (y / height) * 40 + next() * grain;
      for (const base of [r, g, b])
        rows[i++] = Math.max(0, Math.min(255, base + light));
    }
  }
  const chunk = (type, data) => {
    const body = Buffer.concat([Buffer.from(type), data]);
    const size = Buffer.alloc(4);
    const sum = Buffer.alloc(4);
    size.writeUInt32BE(data.length);
    sum.writeUInt32BE(crc32(body));
    return Buffer.concat([size, body, sum]);
  };
  const header = Buffer.alloc(13);
  header.writeUInt32BE(width, 0);
  header.writeUInt32BE(height, 4);
  header.set([8, 2, 0, 0, 0], 8);
  return Buffer.concat([
    Buffer.from("\x89PNG\r\n\x1a\n", "latin1"),
    chunk("IHDR", header),
    chunk("IDAT", deflateSync(rows)),
    chunk("IEND", Buffer.alloc(0)),
  ]);
}

const xmlText = (text) =>
  text.replace(/[&<>"]/g, (c) => "&#" + c.charCodeAt(0) + ";");
export const run = (text, props = "") =>
  `<w:r>${props && `<w:rPr>${props}</w:rPr>`}<w:t xml:space="preserve">${xmlText(text)}</w:t></w:r>`;
export const p = (content, props = "") =>
  `<w:p>${props && `<w:pPr>${props}</w:pPr>`}${content}</w:p>`;
export const styled = (style, text) =>
  p(run(text), `<w:pStyle w:val="${style}"/>`);
export const item = (numId, level, text) =>
  p(
    run(text),
    `<w:numPr><w:ilvl w:val="${level}"/><w:numId w:val="${numId}"/></w:numPr>`,
  );
export const cell = (content, props = "") =>
  `<w:tc><w:tcPr>${props}</w:tcPr>${content}</w:tc>`;
export const table = (widths, rows) =>
  `<w:tbl><w:tblPr/><w:tblGrid>${widths.map((w) => `<w:gridCol w:w="${w}"/>`).join("")}</w:tblGrid>${rows
    .map(
      ({ cells, header }) =>
        `<w:tr>${header ? "<w:trPr><w:tblHeader/></w:trPr>" : ""}${cells.join("")}</w:tr>`,
    )
    .join("")}</w:tbl>`;
export const picture = (id, width, height, alt = "") =>
  `<w:r><w:drawing><wp:inline><wp:extent cx="${width * 9525}" cy="${height * 9525}"/><wp:docPr id="1" name="Picture" descr="${xmlText(alt)}"/><a:graphic><a:graphicData uri="http://schemas.openxmlformats.org/drawingml/2006/picture"><pic:pic><pic:blipFill><a:blip r:embed="${id}"/></pic:blipFill></pic:pic></a:graphicData></a:graphic></wp:inline></w:drawing></w:r>`;

const head = '<?xml version="1.0" encoding="UTF-8" standalone="yes"?>';
const spaces =
  'xmlns:w="http://schemas.openxmlformats.org/wordprocessingml/2006/main" xmlns:r="http://schemas.openxmlformats.org/officeDocument/2006/relationships" xmlns:wp="http://schemas.openxmlformats.org/drawingml/2006/wordprocessingDrawing" xmlns:a="http://schemas.openxmlformats.org/drawingml/2006/main" xmlns:pic="http://schemas.openxmlformats.org/drawingml/2006/picture" xmlns:m="http://schemas.openxmlformats.org/officeDocument/2006/math"';
const kinds =
  "http://schemas.openxmlformats.org/officeDocument/2006/relationships/";
const heading = (level, size) =>
  `<w:style w:type="paragraph" w:styleId="Heading${level}"><w:name w:val="heading ${level}"/><w:basedOn w:val="Normal"/><w:pPr><w:outlineLvl w:val="${level - 1}"/></w:pPr><w:rPr><w:b/><w:sz w:val="${size}"/></w:rPr></w:style>`;
const level = (at, format, text) =>
  `<w:lvl w:ilvl="${at}"><w:start w:val="1"/><w:numFmt w:val="${format}"/><w:lvlText w:val="${text}"/></w:lvl>`;

/** A complete file. Media maps relation ids to picture bytes. */
export function docx(
  body,
  { media = {}, links = {}, footnotes = "", extra = {} } = {},
) {
  const parts = {
    "[Content_Types].xml": `${head}<Types xmlns="http://schemas.openxmlformats.org/package/2006/content-types"><Default Extension="rels" ContentType="application/vnd.openxmlformats-package.relationships+xml"/><Default Extension="xml" ContentType="application/xml"/><Default Extension="png" ContentType="image/png"/><Default Extension="emf" ContentType="image/x-emf"/><Override PartName="/word/document.xml" ContentType="application/vnd.openxmlformats-officedocument.wordprocessingml.document.main+xml"/><Override PartName="/word/styles.xml" ContentType="application/vnd.openxmlformats-officedocument.wordprocessingml.styles+xml"/><Override PartName="/word/numbering.xml" ContentType="application/vnd.openxmlformats-officedocument.wordprocessingml.numbering+xml"/><Override PartName="/word/footnotes.xml" ContentType="application/vnd.openxmlformats-officedocument.wordprocessingml.footnotes+xml"/></Types>`,
    "_rels/.rels": `${head}<Relationships xmlns="http://schemas.openxmlformats.org/package/2006/relationships"><Relationship Id="rId1" Type="${kinds}officeDocument" Target="word/document.xml"/></Relationships>`,
    "word/document.xml": `${head}<w:document ${spaces}><w:body>${body}<w:sectPr><w:pgSz w:w="12240" w:h="15840"/><w:pgMar w:top="1440" w:right="1440" w:bottom="1440" w:left="1440"/></w:sectPr></w:body></w:document>`,
    "word/styles.xml": `${head}<w:styles ${spaces}><w:docDefaults><w:rPrDefault><w:rPr><w:rFonts w:ascii="Calibri" w:hAnsi="Calibri"/><w:sz w:val="22"/></w:rPr></w:rPrDefault><w:pPrDefault><w:pPr><w:spacing w:after="160"/></w:pPr></w:pPrDefault></w:docDefaults><w:style w:type="paragraph" w:default="1" w:styleId="Normal"><w:name w:val="Normal"/></w:style>${heading(1, 32)}${heading(2, 26)}</w:styles>`,
    "word/numbering.xml": `${head}<w:numbering ${spaces}><w:abstractNum w:abstractNumId="0">${level(0, "bullet", "•")}${level(1, "bullet", "◦")}</w:abstractNum><w:abstractNum w:abstractNumId="1">${level(0, "decimal", "%1.")}${level(1, "lowerLetter", "%2)")}</w:abstractNum><w:abstractNum w:abstractNumId="2">${level(0, "decimal", "%1")}${level(1, "decimal", "%1.%2")}</w:abstractNum><w:num w:numId="1"><w:abstractNumId w:val="0"/></w:num><w:num w:numId="2"><w:abstractNumId w:val="1"/></w:num><w:num w:numId="3"><w:abstractNumId w:val="2"/></w:num></w:numbering>`,
    "word/footnotes.xml": `${head}<w:footnotes ${spaces}>${footnotes}</w:footnotes>`,
    ...extra,
  };
  const rel = (id, type, target, mode = "") =>
    `<Relationship Id="${id}" Type="${kinds}${type}" Target="${xmlText(target)}"${mode}/>`;
  parts["word/_rels/document.xml.rels"] =
    `${head}<Relationships xmlns="http://schemas.openxmlformats.org/package/2006/relationships">${rel("s1", "styles", "styles.xml")}${rel("s2", "numbering", "numbering.xml")}${rel("s3", "footnotes", "footnotes.xml")}${Object.entries(
      media,
    )
      .map(([id, { type = "png" }]) => rel(id, "image", `media/${id}.${type}`))
      .join("")}${Object.entries(links)
      .map(([id, url]) => rel(id, "hyperlink", url, ' TargetMode="External"'))
      .join("")}</Relationships>`;
  for (const [id, { type = "png", data }] of Object.entries(media))
    parts[`word/media/${id}.${type}`] = data;
  return zip(parts);
}

/** Invented prose with the word frequencies of a real language. */
function prose(seed) {
  const next = random(seed);
  const starts = "b c d f g h l m n p r s t v w st tr ch pl gr".split(" ");
  const middles = "a e i o u ai ea ou".split(" ");
  const ends = ["", "n", "r", "s", "t", "l", "nd", "ck", "ng"];
  const one = (list) => list[Math.floor(next() * list.length)];
  const words = Array.from({ length: 12000 }, (_, i) =>
    Array.from(
      { length: i < 60 ? 1 : i < 2000 ? 2 : 3 },
      () => one(starts) + one(middles) + one(ends),
    ).join(""),
  );
  const word = () => words[Math.floor(words.length ** next()) - 1] ?? words[0];
  return {
    next,
    text(count) {
      let text = "";
      for (let i = 0, left = 0; i < count; i++) {
        const first = !left;
        if (first) left = 7 + Math.floor(next() * 14);
        const w = word();
        text += (i ? " " : "") + (first ? w[0].toUpperCase() + w.slice(1) : w);
        if (!--left || i === count - 1) {
          text += ".";
          left = 0;
        } else if (next() < 0.08) text += ",";
      }
      return text;
    },
  };
}

/** About 500 words a page, with a picture every fourth page and a table every
 * fifth. LibreOffice lays the 1,000-page version out in about 1,000. */
export function longDocx(pages) {
  const { next, text } = prose(pages);
  const media = {};
  let body = "";
  for (let page = 1; page <= pages; page++) {
    if (page % 4 === 1) body += styled("Heading1", `Chapter ${(page + 3) / 4}`);
    else if (page % 2) body += styled("Heading2", text(5));
    const hasPicture = page % 4 === 0;
    const hasTable = page % 5 === 0;
    let words = 490 - (hasPicture ? 210 : 0) - (hasTable ? 130 : 0);
    while (words > 0) {
      const size = Math.min(words, 40 + Math.floor(next() * 70));
      words -= size;
      // Real paragraphs mix formatting, which costs space in the shared copy.
      body += p(
        next() < 0.35
          ? run(text(6), "<w:b/>") + run(" " + text(size - 6))
          : run(text(size)),
      );
    }
    if (hasPicture) {
      const id = "image" + page / 4;
      media[id] = { data: png(480, 300, page) };
      body += p(picture(id, 480, 300, "Figure " + page / 4));
    }
    if (hasTable)
      body += table(
        [2340, 2340, 2340, 2340],
        Array.from({ length: 7 }, (_, row) => ({
          header: !row,
          cells: Array.from({ length: 4 }, (_, column) =>
            cell(
              p(
                run(
                  row
                    ? column
                      ? (next() * 1000).toFixed(2)
                      : `Row ${page}.${row}`
                    : `Column ${column + 1}`,
                ),
                '<w:spacing w:after="0"/>',
              ),
            ),
          ),
        })),
      );
  }
  return docx(body + p(run("The last line of a long document.")), { media });
}

/** One of each thing an upload has to keep, and some it must refuse. */
export function sampleDocx() {
  const plain = (text) => p(run(text));
  const body = [
    styled("Heading1", "Quarterly review"),
    p(
      run("Plain, ") +
        run("bold", "<w:b/>") +
        run(", ") +
        run("italic", "<w:i/>") +
        run(", ") +
        run("large red", '<w:color w:val="C00000"/><w:sz w:val="36"/>') +
        run(" and ") +
        `<w:hyperlink r:id="site">${run("a link")}</w:hyperlink>` +
        run(".") +
        '<w:r><w:footnoteReference w:id="2"/></w:r>',
      '<w:jc w:val="center"/>',
    ),
    item(1, 0, "First bullet"),
    item(1, 1, "Nested bullet"),
    item(1, 0, "Second bullet"),
    item(2, 0, "Step one"),
    plain("A paragraph between the steps."),
    item(2, 0, "Step two"),
    p(picture("blue", 320, 200, "A blue gradient")),
    table(
      [3120, 3120, 3120],
      [
        {
          header: true,
          cells: [
            cell(plain("Region"), '<w:shd w:val="clear" w:fill="D9E2F3"/>'),
            cell(plain("Sales"), '<w:gridSpan w:val="2"/>'),
          ],
        },
        {
          cells: [
            cell(plain("North"), '<w:vMerge w:val="restart"/>'),
            cell(plain("Q1")),
            cell(plain("120")),
          ],
        },
        {
          cells: [
            cell(p(""), "<w:vMerge/>"),
            cell(plain("Q2")),
            cell(p(picture("blue", 60, 40))),
          ],
        },
        // Word allows a short row. The editor needs it filled.
        { cells: [cell(plain("South")), cell(plain("Q1"))] },
      ],
    ),
    // Nothing here may become a link, a script or a style of its own.
    p(
      `<w:hyperlink r:id="script">${run("not a link")}</w:hyperlink>` +
        run(" <img src=x onerror=alert(1)> ") +
        run(
          "odd font",
          '<w:rFonts w:ascii="x;background:url(https://example.org/)"/>',
        ) +
        picture("vector", 50, 50) +
        picture("fake", 50, 50),
    ),
    p(
      `<w:ins w:id="1">${run("Kept insertion.")}</w:ins><w:del w:id="2"><w:r><w:delText>Removed.</w:delText></w:r></w:del>`,
    ),
    plain("The end."),
  ].join("");
  return docx(body, {
    media: {
      blue: { data: png(320, 200, 7) },
      vector: { type: "emf", data: Buffer.from("not drawable") },
      fake: { data: Buffer.from("<script>alert(1)</script>") },
    },
    links: {
      site: "https://example.org/report",
      script: "javascript:alert(1)",
    },
    footnotes: `<w:footnote w:id="2">${plain("The source of the figure.")}</w:footnote>`,
  });
}

if (import.meta.url === `file://${process.argv[1]}`) {
  const [, , pages = "1000", path = "long.docx"] = process.argv;
  const data = pages === "sample" ? sampleDocx() : longDocx(Number(pages));
  writeFileSync(path, data);
  console.log(path, data.length, "bytes");
}
