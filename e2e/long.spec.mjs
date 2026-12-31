import { writeFileSync } from "node:fs";
import { expect, test } from "playwright/test";
import { longDocx } from "../scripts/docx-fixture.mjs";
import {
  account,
  editor,
  invite,
  pictures,
  saved,
  serve,
} from "./uploads.mjs";

serve();
// A trace copies the whole page at every step, which would be most of the time
// measured here.
test.use({ trace: "off", video: "off" });
const measured = [];
test.afterAll(() => {
  for (const report of measured)
    console.log("Long document " + JSON.stringify(report));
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
  // Time inside the page, up to the first frame after the document appears.
  const opened = (page) =>
    page.waitForFunction(
      ([selector, text]) =>
        document.querySelector(selector)?.lastElementChild?.textContent ===
          text &&
        new Promise((resolve) => {
          requestAnimationFrame(() =>
            setTimeout(() => resolve(Math.round(performance.now()))),
          );
        }),
      [editor, last],
      { timeout: 120000 },
    );
  const ready = async (page) => {
    await expect(page.locator(editor)).toBeEditable({ timeout: 120000 });
    await expect(page.locator(editor + " > p").last()).toContainText(last);
    await saved(page, 60000);
  };
  let start = performance.now();
  await a.getByLabel("Word document").setInputFiles(path);
  await a.waitForURL(/room=/, { timeout: 180000 });
  report.importMs = since(start);
  await opened(a);
  report.importToEditableMs = since(start);
  await ready(a);
  await a.reload({ waitUntil: "commit" });
  report.reopenToEditableMs = await (await opened(a)).jsonValue();
  await ready(a);
  await invite(a, b, "editor");
  report.secondPersonOpensMs = await (await opened(b)).jsonValue();
  await ready(b);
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
  expect(report.msPerKey).toBeLessThan(400);
  expect(report.openReplyBytes).toBeLessThan(4_400_000);
  expect(report.createRequestBytes).toBeLessThan(4_400_000);
  await Promise.all([one.close(), two.close()]);
});
