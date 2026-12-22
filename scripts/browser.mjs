import assert from "node:assert/strict";
import { randomUUID } from "node:crypto";
import { mkdtempSync } from "node:fs";
import { createServer } from "node:http";
import { tmpdir } from "node:os";
import { join } from "node:path";
import next from "next";
import { chromium, firefox, webkit } from "playwright";
import { collaboration } from "./collaboration.mjs";

process.env.SYNCROOM_SITE_MODE = "editor";
delete process.env.SYNCROOM_CUTOVER;
process.env.SYNCROOM_BACKEND = "sqlite";
process.env.SYNCROOM_DB = join(
  mkdtempSync(join(tmpdir(), "syncroom-")),
  "browser.sqlite",
);
const app = next({ dev: false, hostname: "127.0.0.1" });
await app.prepare();
const http = createServer(app.getRequestHandler());
await new Promise((resolve) => http.listen(0, "127.0.0.1", resolve));
const base = "http://127.0.0.1:" + http.address().port;
console.log(base, await (await fetch(base + "/api/health")).json());
const desktop = process.argv.includes("--desktop");
const mixed = process.argv.includes("--mixed");
const browsers = [];
const errors = [];
const run = randomUUID();
const editor = "[aria-label='Document body']";
async function checkBrowserZoom(page, name) {
  const session = await page.context().newCDPSession(page);
  try {
    const { cssVisualViewport: vp } = await session.send(
      "Page.getLayoutMetrics",
    );
    console.log(name, "browser zoom", vp.zoom, "visual scale", vp.scale);
    assert.equal(vp.scale, 1);
    assert.ok(Math.abs(vp.zoom - 1) < 0.001, "Expected default browser zoom");
  } finally {
    await session.detach();
  }
}
async function signup(name) {
  const mobile = mixed && name === "Bob";
  const engine = mobile
    ? webkit
    : mixed && name === "Carol"
      ? firefox
      : chromium;
  const installed = {
    Alice: [
      "Google Chrome",
      join(
        process.env.ProgramFiles ?? "",
        "Google",
        "Chrome",
        "Application",
        "chrome.exe",
      ),
    ],
    Bob: [
      "Microsoft Edge",
      join(
        process.env["ProgramFiles(x86)"] ?? "",
        "Microsoft",
        "Edge",
        "Application",
        "msedge.exe",
      ),
    ],
    Carol: [
      "Brave",
      join(
        process.env.ProgramFiles ?? "",
        "BraveSoftware",
        "Brave-Browser",
        "Application",
        "brave.exe",
      ),
    ],
  };
  const browser = await engine.launch(
    desktop
      ? { headless: false, executablePath: installed[name][1] }
      : {
          executablePath:
            engine === chromium
              ? process.env.SYNCROOM_TEST_CHROMIUM
              : undefined,
        },
  );
  browsers.push(browser);
  console.log(
    name,
    desktop ? installed[name][0] : engine.name(),
    browser.version(),
  );
  const page = await browser.newPage(
    desktop
      ? { viewport: null }
      : mobile
        ? {
            viewport: { width: 390, height: 844 },
            isMobile: true,
            hasTouch: true,
            deviceScaleFactor: 2,
          }
        : {},
  );
  page.setDefaultTimeout(12000);
  page.on("pageerror", (e) => {
    errors.push(e.message);
    console.error(e.message);
  });
  if (desktop) await page.keyboard.press("Control+0");
  await page.goto(base);
  if (desktop) await checkBrowserZoom(page, installed[name][0]);
  await page.getByRole("button", { name: "Create account" }).click();
  await page.locator("[name=name]").fill(name);
  await page.locator("[name=email]").fill(name + run + "@example.org");
  await page.locator("[name=password]").fill("local-test-123");
  await page.getByRole("button", { name: "Create account" }).click();
  await page.getByText("New document", { exact: false }).first().waitFor();
  return page;
}
const waitText = (page, value) =>
  page.waitForFunction(
    ([sel, v]) => document.querySelector(sel)?.textContent.includes(v),
    [editor, value],
  );
async function share(owner) {
  await owner.getByRole("button", { name: "Share", exact: true }).click();
  await owner.getByLabel("Invitation access").waitFor();
}
async function closeShare(owner) {
  await owner.getByRole("button", { name: "Close", exact: true }).click();
}
async function setRole(owner, role) {
  await share(owner);
  if (role === "remove") owner.once("dialog", (dialog) => dialog.accept());
  const response = owner.waitForResponse(
    (r) =>
      r.url() === base + "/api/local" &&
      r.request().postDataJSON()?.action === "access",
  );
  await owner.getByLabel("Access for Bob").selectOption(role);
  assert.ok((await response).ok());
  await closeShare(owner);
}
async function type(page, text) {
  if (mixed && (await page.evaluate(() => navigator.maxTouchPoints > 0)))
    await page.locator(editor).tap();
  else await page.locator(editor).click();
  await page.keyboard.press("Control+End");
  await page.keyboard.insertText(text);
}
try {
  const a = await signup("Alice"),
    b = await signup("Bob"),
    c = await signup("Carol");
  await a.getByRole("button", { name: /New document/ }).click();
  await a.locator("[name=title]").fill("Working draft");
  await a.getByRole("button", { name: "Create document" }).click();
  await a.locator(editor).waitFor();
  assert.ok(new URL(a.url()).searchParams.get("room"));
  for (const [page, role] of [
    [b, "editor"],
    [c, "viewer"],
  ]) {
    await share(a);
    await a.getByLabel("Invitation access").selectOption(role);
    await a.getByRole("button", { name: "Create invite link" }).click();
    const link = await a.getByLabel("Invitation link").inputValue();
    assert.equal(new URL(link).origin, base);
    await closeShare(a);
    await page.goto(link);
    await page.locator(editor).waitFor();
  }
  assert.equal(
    await c.locator(editor).getAttribute("contenteditable"),
    "false",
  );
  console.log(
    "Three accounts, UI creation, editor and viewer invitations passed",
  );
  await a.locator(editor).click();
  await a.keyboard.press("Control+b");
  await a.keyboard.insertText("Heading");
  await waitText(b, "Heading");
  assert.ok(
    (
      await b
        .locator(editor + " strong")
        .first()
        .innerText()
    ).includes("Heading"),
  );
  await Promise.all([type(a, "Alpha"), type(b, "Beta")]);
  for (const page of [a, b, c])
    for (const term of ["Alpha", "Beta"]) await waitText(page, term);
  const plain = (page) =>
    page.locator(editor).evaluate((el) => {
      const copy = el.cloneNode(true);
      for (const node of copy.querySelectorAll(".room-caret")) node.remove();
      return copy.textContent;
    });
  assert.equal(await plain(a), await plain(b));
  await a.locator(editor).click();
  await a.keyboard.press("Control+End");
  await b.locator(".room-caret").first().waitFor({ state: "attached" });
  for (const page of [a, c])
    await page.getByRole("button", { name: "Comments", exact: true }).click();
  await a.getByLabel("Add a comment").fill("Review together");
  await a.getByRole("button", { name: "Comment", exact: true }).click();
  await c.getByText("Review together").waitFor();
  const zoom = a.getByLabel("Zoom");
  await zoom.selectOption("150");
  for (const page of [a, b, c]) {
    const paper = page.locator(".room-page");
    if (page === a)
      assert.equal(
        await paper.evaluate((el) => Number(getComputedStyle(el).zoom)),
        1.5,
      );
    await page.emulateMedia({ media: "print" });
    assert.ok(await page.locator(editor).isVisible());
    assert.ok((await plain(page)).includes("Heading"));
    assert.equal(
      await page
        .locator(
          ".sr-bar:visible,.room-tools:visible,.room-comments:visible,.room-stats:visible,.room-caret:visible",
        )
        .count(),
      0,
    );
    assert.equal(
      await paper.evaluate((el) => Number(getComputedStyle(el).zoom)),
      1,
    );
    assert.equal(
      await page
        .locator(".room-scroll")
        .evaluate((el) => getComputedStyle(el).overflow),
      "visible",
    );
    await page.emulateMedia({ media: "screen" });
    assert.ok(await page.locator(".room-tools").isVisible());
  }
  assert.equal(
    await a
      .locator(".room-page")
      .evaluate((el) => Number(getComputedStyle(el).zoom)),
    1.5,
  );
  await zoom.selectOption("100");
  console.log("Print layout and screen zoom restoration passed");
  if (process.env.SYNCROOM_SCREENSHOT)
    await a.screenshot({ path: process.env.SYNCROOM_SCREENSHOT });
  await c.getByRole("button", { name: "Close comments" }).click();
  if (!desktop) await c.setViewportSize({ width: 390, height: 844 });
  assert.ok(
    await c.evaluate(() => document.documentElement.scrollWidth <= innerWidth),
  );
  console.log(
    "Rich text, cursor, comments, viewport width and concurrent edits converged",
  );
  await b.context().setOffline(true);
  await type(b, "OfflineDraft");
  const peer = a.locator('.sr-peers [title="Bob"]');
  await peer.waitFor({ state: "detached", timeout: 25000 });
  console.log("Disconnected peer expired");
  await b
    .getByText(/Offline · changes/)
    .first()
    .waitFor();
  await type(a, "OnlineDraft");
  await waitText(c, "OnlineDraft");
  await b.context().setOffline(false);
  await waitText(b, "OnlineDraft");
  await waitText(a, "OfflineDraft");
  await peer.waitFor({ state: "attached" });
  // Simulate a lost HTTP response after the SQLite transaction committed.
  let dropped = false;
  await a.route("**/api/local", async (route) => {
    const data = route.request().postDataJSON();
    if (data.action === "sync" && data.update && !dropped) {
      const result = await route.fetch();
      dropped = result.ok();
      return route.abort();
    }
    await route.continue();
  });
  await type(a, "RetryOnce");
  await waitText(c, "RetryOnce");
  await a.locator('[role="status"]').filter({ hasText: "Saved" }).waitFor();
  assert.ok(dropped);
  await a.unroute("**/api/local");
  assert.equal((await plain(c)).split("RetryOnce").length, 2);
  console.log("Lost acknowledgement retried without duplicate text");
  await b.context().setOffline(true);
  await type(b, "Recovered");
  await b
    .getByText(/Offline · changes/)
    .first()
    .waitFor();
  await b.goto("about:blank");
  await b.context().setOffline(false);
  await b.goto(a.url());
  await waitText(c, "Recovered");
  await a.reload();
  await waitText(a, "Recovered");
  console.log("Reconnect, offline page exit, replay and reload passed");
  await collaboration({ a, b, c, editor });

  await b.context().setOffline(true);
  await type(b, "NotAuthorized");
  await b
    .getByText(/Offline · changes/)
    .first()
    .waitFor();
  await setRole(a, "viewer");
  await b.context().setOffline(false);
  await b.locator(editor + "[contenteditable=false]").waitFor();
  assert.ok(!(await plain(b)).includes("NotAuthorized"));
  assert.ok(!(await plain(a)).includes("NotAuthorized"));
  await setRole(a, "remove");
  await b.locator(editor).waitFor({ state: "detached" });
  if (desktop)
    for (const page of [a, b, c]) await checkBrowserZoom(page, "Final");
  assert.deepEqual(errors, []);
  console.log("Active downgrade and removal passed");
} catch (error) {
  for (const browser of browsers)
    for (const ctx of browser.contexts())
      for (const page of ctx.pages())
        console.log(
          (
            await page
              .locator("body")
              .innerText({ timeout: 1000 })
              .catch(() => "")
          ).slice(0, 450),
        );
  console.error(error);
  process.exitCode = 1;
} finally {
  await Promise.all(browsers.map((browser) => browser.close()));
  http.closeAllConnections();
  http.close();
  await app.close();
}
