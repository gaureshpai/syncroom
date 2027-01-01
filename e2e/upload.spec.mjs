import { expect, test } from "playwright/test";
import {
  docx,
  item,
  p,
  picture,
  png,
  run,
  sampleDocx,
  zip,
} from "../scripts/docx-fixture.mjs";
import {
  account,
  base,
  button,
  editor,
  invite,
  pictures,
  saved,
  serve,
} from "./uploads.mjs";

const type =
  "application/vnd.openxmlformats-officedocument.wordprocessingml.document";
serve();
// Kept with the test results, so a reviewer can watch an upload.
test.use({ video: "on" });
const choose = (page, name, buffer, mimeType = type) =>
  page.getByLabel("Word document").setInputFiles({ name, mimeType, buffer });
const drawn = (page) =>
  page
    .locator(pictures)
    .evaluateAll((all) =>
      all.map((i) => i.complete && i.naturalWidth > 0 && i.naturalWidth),
    );
/** Everything the shared copy holds, without what differs per browser. */
const content = (page) =>
  page.locator(editor).evaluate((el) => {
    const copy = el.cloneNode(true);
    for (const extra of copy.querySelectorAll(
      ".room-caret,.ProseMirror-widget,.ProseMirror-trailingBreak,.ProseMirror-separator",
    ))
      extra.remove();
    return copy.innerHTML.replace(/ class="[^"]*"/g, "");
  });

test("File, Upload opens a Word document with its pictures and tables for everyone", async ({
  page,
  browser,
}) => {
  const problems = [];
  page.on("dialog", (dialog) => {
    problems.push("dialog " + dialog.message());
    void dialog.dismiss();
  });
  page.on("request", (request) => {
    if (!request.url().startsWith(base) && !/^(data|blob):/.test(request.url()))
      problems.push("request " + request.url());
  });
  await account(page, "Uploader");
  await button(page, /New document/).click();
  await button(page, "Create document").click();
  await expect(page.locator(editor)).toBeEditable();
  const first = page.url();

  await page.getByText("File", { exact: true }).click();
  const chooser = page.waitForEvent("filechooser");
  await button(page, "Upload Word document (.docx)…").click();
  await (await chooser).setFiles({
    name: "Quarterly review.docx",
    mimeType: type,
    buffer: sampleDocx(),
  });
  const dialog = page.getByRole("dialog");
  await expect(dialog).toContainText("Your document is ready");
  await expect(dialog.getByRole("listitem")).toHaveText([
    "Footnotes moved to the end of the document.",
    "Pictures in formats browsers can’t show, such as EMF, WMF and TIFF, were left out.",
    "Tracked changes were accepted.",
    "Some pictures were damaged and were left out.",
  ]);
  await button(page, "Open document").click();
  await expect(page.getByLabel("Document title")).toHaveValue(
    "Quarterly review",
  );
  expect(page.url()).not.toBe(first);
  const body = page.locator(editor);
  async function check(who) {
    const body = who.locator(editor);
    await expect(body.getByRole("heading", { level: 1 })).toHaveText(
      "Quarterly review",
    );
    await expect(body.locator("ul ul li")).toHaveText("Nested bullet");
    await expect(body.locator("ol").nth(1)).toHaveAttribute("start", "2");
    await expect(
      body.locator('a[href="https://example.org/report"]'),
    ).toHaveText("a link");
    const table = body.locator("table");
    await expect(table.locator("tr")).toHaveCount(4);
    await expect(table.locator('th[colspan="2"]')).toHaveText("Sales");
    await expect(table.locator('td[rowspan="2"]')).toHaveText("North");
    await expect(table.locator("tr").nth(3).locator("td")).toHaveCount(3);
    await expect(table.locator("th").first()).toHaveCSS(
      "background-color",
      "rgb(217, 226, 243)",
    );
    await expect(who.locator(pictures)).toHaveCount(2);
    await expect.poll(() => drawn(who)).toEqual([320, 320]);
    await expect(who.locator(pictures).first()).toHaveAttribute(
      "alt",
      "A blue gradient",
    );
    // Nothing sticks out of the page, and the picture keeps its size.
    const [paper, grid, image] = await Promise.all(
      [body, table, who.locator(pictures).first()].map((l) => l.boundingBox()),
    );
    expect(grid.width).toBeGreaterThan(500);
    expect(grid.x + grid.width).toBeLessThanOrEqual(paper.x + paper.width);
    expect([image.width, image.height]).toEqual([320, 200]);
  }
  await check(page);
  await saved(page);
  // Uploaded text stays text.
  await expect(body).toContainText("<img src=x onerror=alert(1)>");
  await expect(body.locator('a[href^="javascript"], script')).toHaveCount(0);
  expect(await body.innerHTML()).not.toContain("url(");

  await page.reload();
  await check(page);
  const context = await browser.newContext();
  const guest = await context.newPage();
  await account(guest, "Reader");
  await invite(page, guest, "editor");
  await check(guest);

  // Both people edit the same table.
  await guest.locator(editor + " td", { hasText: "120" }).click();
  await guest.keyboard.press("End");
  await guest.keyboard.type("0 units");
  await expect(body.locator("td", { hasText: "1200 units" })).toBeVisible();
  await page.locator(editor + " td", { hasText: "South" }).click();
  await page.getByText("Table", { exact: true }).click();
  await button(page, "Insert row below").click();
  await expect(guest.locator(editor + " tr")).toHaveCount(5);
  await page
    .locator(editor + " tr")
    .nth(4)
    .locator("td")
    .first()
    .click();
  await page.keyboard.type("West");
  await expect(guest.locator(editor + " tr").nth(4)).toContainText("West");
  await Promise.all([saved(page), saved(guest)]);
  expect(await content(page)).toBe(await content(guest));

  const download = page.waitForEvent("download");
  await page.getByLabel("Download", { exact: true }).selectOption("html");
  const stream = await (await download).createReadStream();
  let html = "";
  for await (const chunk of stream) html += chunk;
  expect(html.match(/src="data:image\/png;base64,/g)).toHaveLength(2);
  expect(html).not.toContain("/api/files");
  await page.screenshot({
    path: test.info().outputPath("uploaded.png"),
    fullPage: true,
  });
  expect(problems).toEqual([]);
  await context.close();
});

test("numbered lists count and look as they do in Word", async ({ page }) => {
  await account(page, "Counter");
  const level = (at, format, text, more = "") =>
    `<w:lvl w:ilvl="${at}"><w:start w:val="1"/><w:numFmt w:val="${format}"/>${more}<w:lvlText w:val="${text}"/></w:lvl>`;
  const numbering = `<w:numbering xmlns:w="http://schemas.openxmlformats.org/wordprocessingml/2006/main">
    <w:abstractNum w:abstractNumId="1">${level(0, "upperRoman", "%1.")}${level(1, "lowerLetter", "%2)", '<w:lvlRestart w:val="0"/>')}</w:abstractNum>
    <w:abstractNum w:abstractNumId="2">${level(0, "decimal", "%1.")}${level(1, "decimal", "%1.%2")}</w:abstractNum>
    <w:abstractNum w:abstractNumId="3">${level(0, "upperLetter", "(%1)")}${level(1, "lowerRoman", "%2.")}</w:abstractNum>
    <w:num w:numId="1"><w:abstractNumId w:val="1"/></w:num>
    <w:num w:numId="2"><w:abstractNumId w:val="2"/></w:num>
    <w:num w:numId="3"><w:abstractNumId w:val="3"/><w:lvlOverride w:ilvl="1"><w:startOverride w:val="5"/></w:lvlOverride></w:num>
    <w:num w:numId="4"><w:abstractNumId w:val="3"/></w:num></w:numbering>`;
  const items = (numId, ...levels) =>
    levels.map((at) => item(numId, at, "Item")).join("");
  const body =
    items(1, 0, 1, 0, 1) +
    p(run("Between")) +
    items(2, 0, 1, 1, 0) +
    p(run("Between")) +
    items(3, 0, 1, 0, 1) +
    p(run("Between")) +
    items(4, 0);
  await page.getByLabel("Word document").setInputFiles({
    name: "Numbers.docx",
    mimeType: type,
    buffer: docx(body, { extra: { "word/numbering.xml": numbering } }),
  });
  const dialog = page.getByRole("dialog");
  await expect(dialog.getByRole("listitem")).toHaveText([
    "Numbers such as 1.1 became part of the text.",
  ]);
  // The document is in the list even if the person closes the window.
  await button(page, "Close").click();
  await page.getByText("Numbers", { exact: true }).click();
  await expect(page.locator(editor)).toBeEditable();
  const lists = await page
    .locator(editor + " ol")
    .evaluateAll((all) =>
      all.map((ol) => [ol.start, getComputedStyle(ol).listStyleType]),
    );
  expect(lists).toEqual([
    [1, "upper-roman"],
    [1, "lower-alpha"],
    [2, "lower-alpha"],
    [1, "decimal"],
    [2, "decimal"],
    [1, "upper-alpha"],
    [5, "lower-roman"],
    [5, "lower-roman"],
    // A second list of the same definition carries on, as in Word.
    [3, "upper-alpha"],
  ]);
  await expect(page.locator(editor)).toContainText("1.1 Item");
  await expect(page.locator(editor)).toContainText("1.2 Item");
});

test("a file that cannot be opened says why and leaves no document", async ({
  page,
}) => {
  await account(page, "Careful");
  const dialog = page.getByRole("dialog");
  const good = sampleDocx();
  for (const [name, buffer, message] of [
    ["notes.pdf", good, /ends in \.docx/],
    ["empty.docx", Buffer.alloc(0), /damaged or is not a Word document/],
    ["text.docx", Buffer.from("plain text"), /damaged or is not/],
    ["cut.docx", good.subarray(0, good.length / 2), /damaged or is not/],
    ["sheet.docx", zip({ "xl/workbook.xml": "<x/>" }), /damaged or is not/],
    ["broken.docx", docx("<w:p><w:r></w:p>"), /damaged or is not/],
    [
      "old.docx",
      Buffer.from("d0cf11e0a1b11ae100000000", "hex"),
      /older \.doc file or it is password protected/,
    ],
    [
      "bomb.docx",
      docx("", { extra: { "word/document.xml": Buffer.alloc(210_000_000) } }),
      /too large/,
    ],
    [
      "wide.docx",
      docx(
        `<w:tbl><w:tr><w:trPr><w:gridBefore w:val="10000000"/></w:trPr><w:tc>${p("")}</w:tc></w:tr></w:tbl>`,
      ),
      /table in this document is too big/,
    ],
    [
      "words.docx",
      docx(p(run("word ".repeat(1_700_000)))),
      /too long for Syncroom/,
    ],
  ]) {
    await choose(page, name, buffer);
    await expect(dialog.getByRole("alert"), name).toContainText(message, {
      timeout: 30000,
    });
    await button(page, "Close").click();
  }
  // A picture that cannot be saved takes its document with it.
  await page.route("**/api/files?**", (route) =>
    route.fulfill({ status: 403, json: { error: "Denied" } }),
  );
  await choose(page, "pictures.docx", good);
  await expect(dialog.getByRole("alert")).toContainText("could not be saved");
  await button(page, "Close").click();
  await page.unroute("**/api/files?**");
  // So does closing the window partway.
  let release;
  const held = new Promise((resolve) => {
    release = resolve;
  });
  await page.route("**/api/files?**", async (route) => {
    await held;
    await route.continue().catch(() => {});
  });
  await choose(page, "cancelled.docx", good);
  await expect(dialog).toContainText("Saving pictures… 0 of");
  const removed = page.waitForResponse(
    (r) => r.request().postDataJSON?.()?.action === "delete",
  );
  await button(page, "Close").click();
  expect((await removed).status()).toBe(200);
  release();
  await page.unrouteAll({ behavior: "ignoreErrors" });
  await page.reload();
  await expect(page.getByText("No documents yet")).toBeVisible();
  // Nobody can tell whether a lost reply made the document, so say that.
  await page.route("**/api/local", (route) =>
    route.request().postDataJSON().action === "create"
      ? route.abort()
      : route.continue(),
  );
  await choose(page, "lost.docx", good);
  await expect(dialog.getByRole("alert")).toContainText(
    "If “lost” is in your documents, delete it",
  );
  await button(page, "Close").click();
  await page.unroute("**/api/local");
  // The same page still takes a good file.
  await choose(page, "One line.docx", docx(p(run("Hello"))));
  await expect(page.locator(editor)).toHaveText("Hello");
});

test("a picture over the storage limit is made smaller", async ({ page }) => {
  await account(page, "Photographer");
  const data = png(1800, 1200, 3, 90);
  expect(data.length).toBeGreaterThan(4_000_000);
  await choose(
    page,
    "Photo.docx",
    docx(p(picture("photo", 900, 600)), { media: { photo: { data } } }),
  );
  const image = page.locator(pictures);
  await expect(image).toHaveAttribute("width", "624");
  await expect.poll(() => drawn(page)).not.toEqual([false]);
});
