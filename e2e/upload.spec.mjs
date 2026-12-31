import { fork } from "node:child_process";
import { once } from "node:events";
import { mkdtempSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { expect, test } from "playwright/test";
import {
  docx,
  longDocx,
  p,
  picture,
  png,
  run,
  sampleDocx,
  zip,
} from "../scripts/docx-fixture.mjs";

const type =
  "application/vnd.openxmlformats-officedocument.wordprocessingml.document";
const editor = '[aria-label="Document body"]';
let base;
let server;
test.skip(
  !!process.env.SYNCROOM_TEST_URL,
  "The container run covers storage, not uploads.",
);
test.beforeAll(async () => {
  server = fork(new URL("../scripts/test-server.mjs", import.meta.url), [], {
    windowsHide: true,
    env: {
      ...process.env,
      NEXT_TELEMETRY_DISABLED: "1",
      SYNCROOM_DB: join(
        mkdtempSync(join(tmpdir(), "syncroom-upload-")),
        "test.sqlite",
      ),
    },
  });
  const [port] = await Promise.race([
    once(server, "message"),
    once(server, "exit").then(() => {
      throw Error("Test server stopped during startup");
    }),
  ]);
  base = "http://127.0.0.1:" + port;
});
// Kept with the test results, so a reviewer can watch an upload.
test.use({ video: "on" });
const measured = [];
test.afterAll(async () => {
  for (const report of measured)
    console.log("Long document " + JSON.stringify(report));
  if (!server?.connected) return;
  const stop = once(server, "exit");
  server.send("stop");
  await stop;
});

const button = (page, name) =>
  page.getByRole("button", { name, exact: typeof name === "string" });
const saved = (page, timeout = 15000) =>
  expect(page.getByRole("status")).toContainText("Saved", { timeout });
async function account(page, name) {
  await page.goto(base);
  await button(page, "Create account").click();
  await page.locator("[name=name]").fill(name);
  await page.locator("[name=email]").fill(name + "@example.org");
  await page.locator("[name=password]").fill("test-only-password");
  await button(page, "Create account").click();
  await expect(button(page, /New document/)).toBeVisible();
}
async function invite(owner, guest, role) {
  await button(owner, "Share").click();
  await owner.getByLabel("Invitation access").selectOption(role);
  await button(owner, "Create invite link").click();
  const link = await owner.getByLabel("Invitation link").inputValue();
  await button(owner, "Close").click();
  await guest.goto(link);
}
const choose = (page, name, buffer, mimeType = type) =>
  page.getByLabel("Word document").setInputFiles({ name, mimeType, buffer });
// The editor puts empty images of its own beside a picture.
const pictures = editor + " img[data-file]";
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

test("a thousand pages open, scroll, edit and sync", async ({
  browser,
}, info) => {
  test.setTimeout(240000);
  const pages = Number(process.env.SYNCROOM_TEST_PAGES || 1000);
  const file = longDocx(pages);
  const path = info.outputPath("long.docx");
  writeFileSync(path, file);
  const report = { pages, fileMB: +(file.length / 1e6).toFixed(1) };
  // Printed even when a later step fails.
  measured.push(report);
  const since = (start) => Math.round(performance.now() - start);
  const [one, two] = await Promise.all([
    browser.newContext(),
    browser.newContext(),
  ]);
  const a = await one.newPage();
  const b = await two.newPage();
  await Promise.all([account(a, "Author"), account(b, "Second")]);
  for (const page of [a, b])
    page.on("response", async (response) => {
      const sent = response.request();
      if (!sent.url().endsWith("/api/local")) return;
      const action = sent.postDataJSON()?.action;
      const size = sent.postData()?.length ?? 0;
      if (action === "create") report.createRequestBytes = size;
      const reply = (await response.body().catch(() => "")).length;
      if (action === "sync" && reply > 100_000)
        report.openReplyBytes = Math.max(report.openReplyBytes ?? 0, reply);
    });
  const last = "The last line of a long document.";
  const ready = async (page) => {
    await expect(page.locator(editor)).toBeEditable({ timeout: 120000 });
    await expect(page.locator(editor + " > p").last()).toContainText(last);
    await saved(page, 60000);
  };
  let start = performance.now();
  await a.getByLabel("Word document").setInputFiles(path);
  await a.waitForURL(/room=/, { timeout: 180000 });
  report.importMs = since(start);
  await ready(a);
  report.importToEditableMs = since(start);
  start = performance.now();
  await a.reload();
  await ready(a);
  report.reopenToEditableMs = since(start);
  start = performance.now();
  await invite(a, b, "editor");
  await ready(b);
  report.secondPersonOpensMs = since(start);
  const count = (page, what) => page.locator(`${editor} ${what}`).count();
  report.pictures = await count(b, "img[data-file]");
  report.tables = await count(b, "table");
  expect(report.pictures).toBe(Math.floor(pages / 4));
  expect(report.tables).toBe(Math.floor(pages / 5));

  // Type in the middle, where every later position moves.
  const middle = (page) => page.locator(editor + " > p").nth(pages * 2);
  async function typing(page, text) {
    await middle(page).click();
    await page.keyboard.press("End");
    const began = performance.now();
    for (const letter of text) await page.keyboard.press(letter);
    return Math.round((performance.now() - began) / text.length);
  }
  report.msPerKey = await typing(a, "abcdefghijklmnopqrstuvwxyz");
  start = performance.now();
  await expect(middle(b)).toContainText("xyz", { timeout: 60000 });
  report.editReachesSecondMs = since(start);
  report.msPerKeyBothOpen = await typing(b, "ABCDEFGHIJKLMNOPQRSTUVWXYZ");
  start = performance.now();
  await expect(middle(a)).toContainText("XYZ", { timeout: 60000 });
  report.replyReachesFirstMs = since(start);
  await Promise.all([saved(a, 60000), saved(b, 60000)]);

  const pictureNear = a
    .locator(pictures)
    .nth(Math.floor(report.pictures * 0.9));
  start = performance.now();
  await pictureNear.scrollIntoViewIfNeeded();
  await expect
    .poll(() => pictureNear.evaluate((i) => i.complete && i.naturalWidth), {
      timeout: 30000,
    })
    .toBe(480);
  report.jumpToFarPictureMs = since(start);
  await a.screenshot({ path: info.outputPath("long.png") });
  const session = await one.newCDPSession(a);
  await session.send("Performance.enable");
  const { metrics } = await session.send("Performance.getMetrics");
  report.heapMB = Math.round(
    metrics.find((m) => m.name === "JSHeapUsedSize").value / 1e6,
  );
  await a.reload();
  await ready(a);
  await expect(middle(a)).toContainText("XYZ");
  // Generous for a shared runner, but a return to unusable should fail.
  expect(report.msPerKey).toBeLessThan(500);
  expect(report.openReplyBytes).toBeLessThan(4_400_000);
  expect(report.createRequestBytes).toBeLessThan(4_400_000);
  await Promise.all([one.close(), two.close()]);
});
