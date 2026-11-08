import assert from "node:assert/strict";
import test from "node:test";
import {
  createTextExport,
  textExportFilename,
} from "../features/workspace/document-export";

test("text export preserves exact UTF-8 content including line endings and Unicode", async () => {
  const content =
    "First line\r\nಕನ್ನಡ 😀 e\u0301\n<script>literal text</script>\t";
  const file = createTextExport("ಕನ್ನಡ notes 😀", content);
  assert.equal(file.filename, "ಕನ್ನಡ notes 😀.txt");
  assert.equal(file.blob.type, "text/plain;charset=utf-8");
  assert.deepEqual(
    new Uint8Array(await file.blob.arrayBuffer()),
    new TextEncoder().encode(content),
  );
  assert.equal(await file.blob.text(), content);
});

test("export filenames cannot create path segments or inject filename controls", () => {
  for (const title of [
    "../../notes",
    "C:\\Users\\notes",
    "bad\r\nname\u0000.txt",
    "<bad>:name|?*",
    "hidden\u202etxt.exe",
    "isolate\u2066name\u2069",
    "marks\u061c\u200e\u200fname",
    "broken\ud800name",
  ]) {
    const filename = textExportFilename(title);
    assert.equal(filename.endsWith(".txt"), true);
    assert.equal(filename.startsWith("."), false);
    assert.equal(/[<>:"/\\|?*]/.test(filename), false);
    for (const character of filename) {
      const code = character.codePointAt(0) ?? 0;
      assert.equal(code < 32 || (code >= 127 && code <= 159), false);
      assert.equal([0x061c, 0x200e, 0x200f].includes(code), false);
      assert.equal(code >= 0x202a && code <= 0x202e, false);
      assert.equal(code >= 0x2066 && code <= 0x2069, false);
      assert.equal(code >= 0xd800 && code <= 0xdfff, false);
    }
  }
});

test("empty titles and Windows device aliases produce usable text filenames", () => {
  for (const title of ["", " ", "...", ".txt"])
    assert.equal(textExportFilename(title), "document.txt");
  for (const title of [
    "CON",
    "con.txt",
    "PRN",
    "NUL.log",
    "COM1",
    "LPT9",
    "COM¹",
  ])
    assert.equal(textExportFilename(title).startsWith("document-"), true);
  assert.equal(textExportFilename(" Report.txt "), "Report.txt");
  assert.equal(textExportFilename("Report.TXT"), "Report.txt");
});

test("long Unicode filenames stay below filesystem byte limits without splitting characters", () => {
  const filename = textExportFilename("😀".repeat(200));
  assert.equal(filename, `${"😀".repeat(40)}.txt`);
  assert.equal(new TextEncoder().encode(filename).byteLength, 164);
  assert.equal(filename.includes("�"), false);
  assert.equal(
    textExportFilename(`${"x".repeat(159)} .ignored`).endsWith(" .txt"),
    false,
  );
});

test("export snapshots do not change when a later edit or export is made", async () => {
  const first = createTextExport("Notes", "Unsaved local draft");
  const second = createTextExport("Other notes", "Later draft");
  assert.equal(await first.blob.text(), "Unsaved local draft");
  assert.equal(await second.blob.text(), "Later draft");
  assert.equal(await createTextExport("Empty", "").blob.text(), "");
});
