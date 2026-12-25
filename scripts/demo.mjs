// Run after a production build with Playwright Chromium and its FFmpeg installed.
// node scripts/demo.mjs [destination.webm]
import assert from "node:assert/strict";
import { randomUUID } from "node:crypto";
import { mkdtempSync } from "node:fs";
import { createServer } from "node:http";
import { tmpdir } from "node:os";
import { join, resolve } from "node:path";
import { setTimeout as pause } from "node:timers/promises";
import next from "next";
import { chromium } from "playwright";

const dir = mkdtempSync(join(tmpdir(), "syncroom-demo-"));
const destination = resolve(process.argv[2] || "Syncroom-demo.webm");
process.env.SYNCROOM_SITE_MODE = "editor";
delete process.env.SYNCROOM_CUTOVER;
process.env.SYNCROOM_BACKEND = "sqlite";
process.env.SYNCROOM_DB = join(dir, "demo.sqlite");
process.env.NEXT_TELEMETRY_DISABLED = "1";
const host = "127.0.0.1";
const app = next({ dev: false, hostname: host });
await app.prepare();
const server = createServer(app.getRequestHandler());
await new Promise((done) => server.listen(0, host, done));
const base = "http://" + host + ":" + server.address().port;
const size = { width: 1440, height: 900 };
const browser = await chromium.launch();
const editor = "[aria-label='Document body']";
const errors = [];
async function context(options = {}) {
  const ctx = await browser.newContext({
    viewport: size,
    serviceWorkers: "block",
    ...options,
  });
  ctx.setDefaultTimeout(16000);
  await ctx.route(
    (url) => url.origin !== base,
    (r) => r.abort(),
  );
  ctx.on("page", (p) => p.on("pageerror", (e) => errors.push(e.message)));
  return ctx;
}
async function api(ctx, action, data = {}) {
  const res = await ctx.request.post(base + "/api/local", {
    data: { action, ...data },
    maxRedirects: 0,
  });
  assert.ok(res.ok(), action + " failed");
  return res.json();
}
async function account(name) {
  const ctx = await context();
  await api(ctx, "signup", {
    name,
    email: name.toLowerCase() + "@example.invalid",
    password: randomUUID(),
  });
  return ctx;
}

// Only the title card, caption track and click indicator live in this frame.
// The entire editor is the unchanged local app in an iframe.
const stage = `<!doctype html><meta charset="utf-8"><style>
*{box-sizing:border-box}body{margin:0;overflow:hidden;font:22px "Segoe UI",sans-serif;background:#101e39;color:white}
iframe{display:block;margin:24px 32px 0;width:1376px;height:764px;border:none;border-radius:16px;background:white}
footer{height:112px;padding:0 42px;display:flex;align-items:center;gap:26px}
b{font-size:25px;letter-spacing:-.7px}small{color:#83f1cd;font-weight:650;letter-spacing:2px;font-size:15px;padding-left:28px;border-left:1px solid #485974}
#caption{font-size:24px}nav{display:flex;gap:7px;margin-left:auto}nav i{height:6px;width:34px;border-radius:5px;background:#3d506e;transition:background .4s}nav i.on{background:#83f1cd}
main{position:fixed;inset:0;display:grid;place-content:center;justify-items:center;background:radial-gradient(ellipse at 75% 115%,#214fa0,transparent 65%),#101e39;transition:opacity .65s;pointer-events:none}
main svg{width:84px;margin-bottom:24px}h1{margin:0;font-size:96px;font-weight:600;letter-spacing:-5px}main p{margin:18px 0 0;color:#d7e8ff;font-size:32px}
#ring{position:fixed;width:52px;height:52px;border-radius:50%;background:#2368df2e;border:3px solid #2368df;opacity:0;pointer-events:none}
</style><iframe title="Syncroom editor"></iframe><footer><b>Syncroom</b><small></small><span id="caption"></span><nav><i></i><i></i><i></i><i></i></nav></footer>
<div id="ring"></div><main><svg viewBox="0 0 32 38"><path d="M1 4Q1 0 5 0H20L31 11V34Q31 38 27 38H5Q1 38 1 34Z" fill="#377dfa"/><path d="M20 0V9Q20 11 22 11H31" fill="#a6ceff"/><path stroke="white" stroke-width="2" d="M8 17H24M8 22H24M8 27H19"/></svg><h1>Syncroom</h1><p>Plan a field trip together</p></main>`;

async function record() {
  const owner = await account("Asha"),
    partner = await account("Mira");
  const { room } = await api(owner, "create", {
    title: "Field notes  /  Shore walk",
  });
  const { token } = await api(owner, "invite", {
    roomId: room.id,
    role: "editor",
  });
  await api(partner, "join", { token });
  const url = base + "/?room=" + room.id;
  const prep = await owner.newPage();
  await prep.goto(url);
  const body = prep.locator(editor);
  await body.click();
  await prep.keyboard.insertText("FIELD GUIDE   /   01");
  await prep.keyboard.press("Shift+Home");
  await prep.getByLabel("Text color", { exact: true }).fill("#126d61");
  await prep.keyboard.press("End");
  await prep.keyboard.press("Enter");
  await prep.keyboard.insertText("The tide pool walk");
  await prep.keyboard.press("Enter");
  await prep.keyboard.insertText(
    "Meet at the lighthouse on Saturday at 8 am. Bring a notebook and sturdy shoes.",
  );
  await prep.keyboard.press("Enter");
  await prep.getByLabel("Paragraph style").selectOption("2");
  await prep.keyboard.insertText("What to look for");
  await prep.keyboard.press("Enter");
  await prep
    .getByRole("button", { name: "Bulleted list", exact: true })
    .click();
  await prep.keyboard.insertText("Sketch the shape of a limpet shell.");
  await body.locator("li").waitFor();
  await prep.getByRole("status").filter({ hasText: "Saved" }).waitFor();
  const state = await owner.storageState();
  await owner.close();
  const mira = await partner.newPage();
  await mira.goto(url);
  const remote = mira.locator(editor);
  await remote
    .getByText(/Sketch the shape/)
    .first()
    .waitFor();
  // Allow the setup tab's presence lease to end before filming.
  await mira
    .locator('.sr-peers [title="Asha"]')
    .waitFor({ state: "detached", timeout: 24000 });
  const film = await context({
    storageState: state,
    recordVideo: { dir, size },
  });
  await film.route(base + "/walkthrough", (r) =>
    r.fulfill({ contentType: "text/html; charset=utf-8", body: stage }),
  );
  // The site refuses to be framed. Lift that for this local recording only.
  await film.route(base + "/?*", async (route) => {
    const response = await route.fetch();
    const headers = { ...response.headers() };
    delete headers["content-security-policy"];
    delete headers["x-frame-options"];
    await route.fulfill({ response, headers });
  });
  const shot = await film.newPage();
  const video = shot.video();
  await shot.goto(base + "/walkthrough");
  await shot.locator("iframe").evaluate((frame, src) => {
    frame.src = src;
  }, url);
  const ui = shot.frameLocator("iframe");
  const paper = ui.locator(editor);
  async function cue(index, title, text) {
    console.log(title, text);
    await shot.evaluate(
      ([i, title, text]) => {
        document.querySelector("small").textContent = title;
        const caption = document.querySelector("#caption");
        caption.textContent = text;
        caption.animate(
          [
            { opacity: 0, transform: "translateY(5px)" },
            { opacity: 1, transform: "none" },
          ],
          { duration: 300 },
        );
        document.querySelectorAll("nav i").forEach((bar, n) => {
          bar.classList.toggle("on", n < i);
        });
      },
      [index, title, text],
    );
  }
  async function point(control) {
    const box = await control.boundingBox();
    await shot.evaluate(({ x, y, width, height }) => {
      const ring = document.querySelector("#ring");
      ring.style.left = x + width / 2 - 26 + "px";
      ring.style.top = y + height / 2 - 26 + "px";
      ring.animate(
        [
          { opacity: 0.95, transform: "scale(.4)" },
          { opacity: 0, transform: "scale(1.45)" },
        ],
        { duration: 800 },
      );
    }, box);
    await pause(140);
  }
  const button = (page, name) =>
    page.getByRole("button", { name, exact: true });
  const press = async (name) => {
    const target = button(ui, name);
    await point(target);
    await target.click();
    await shot.mouse.move(25, 810);
  };
  const saved = () =>
    ui.getByRole("status").filter({ hasText: "Saved" }).waitFor();
  const card = (opacity) =>
    shot.locator("main").evaluate((el, n) => {
      el.style.opacity = n;
    }, opacity);
  const title = paper.getByText("The tide pool walk", { exact: true });
  await title.waitFor();
  await ui.getByLabel("Zoom").selectOption("125");
  await cue(1, "FORMAT", "Use a heading to make the title stand out.");
  await pause(2100);
  await card(0);
  await pause(1550);
  await title.click();
  await shot.keyboard.press("Home");
  await shot.keyboard.press("Shift+End");
  await pause(700);
  const style = ui.getByLabel("Paragraph style");
  await point(style);
  await style.selectOption("1");
  await paper.locator("h1").waitFor();
  await pause(600);
  await shot.keyboard.press("End");
  await saved();
  await pause(1250);
  await cue(2, "COEDIT", "Mira adds a second activity from another browser.");
  await remote.locator("li").last().click();
  await mira.keyboard.press("End");
  await pause(1100);
  await mira.keyboard.press("Enter");
  await mira.keyboard.type("Count the sea stars in one pool.", { delay: 94 });
  await paper
    .getByText(/Count the sea stars/)
    .first()
    .waitFor();
  await pause(1450);
  await cue(3, "REVIEW", "Select a line and ask a question about it.");
  const line = paper.locator("li").last();
  await line.click();
  await shot.keyboard.press("Home");
  await shot.keyboard.press("Shift+End");
  await pause(780);
  await press("Comments");
  await ui.locator(".room-comments blockquote").waitFor();
  const note = ui.getByLabel("Add a comment");
  await note.pressSequentially("Can we take a photo too?", { delay: 71 });
  await pause(650);
  await press("Comment");
  await button(mira, "Comments").click();
  await mira.getByText("Can we take a photo too?").waitFor();
  await pause(1050);
  await cue(3, "REVIEW", "Mira confirms. Resolve the comments.");
  await mira.getByLabel("Add a comment").fill("Yes, from the path.");
  await button(mira, "Comment").click();
  await ui.getByText("Yes, from the path.").waitFor();
  await pause(2000);
  for (let i = 0; i < 2; i++) {
    const resolveButton = button(ui, "Resolve").first();
    await point(resolveButton);
    await resolveButton.click();
    await pause(520);
  }
  await press("Close comments");
  await pause(800);
  await cue(4, "OFFLINE", "The connection drops. Keep writing on this device.");
  await film.setOffline(true);
  await ui.getByRole("status").filter({ hasText: "Offline" }).waitFor();
  await pause(1150);
  await paper.locator("li").last().click();
  await shot.keyboard.press("End");
  await shot.keyboard.press("Enter");
  await shot.keyboard.type("Take a photo from the path.", { delay: 87 });
  await ui
    .getByRole("status")
    .filter({ hasText: /Offline · changes/ })
    .waitFor();
  await pause(1250);
  await cue(4, "RECONNECT", "Go back online to sync the final activity.");
  await pause(650);
  await film.setOffline(false);
  await saved();
  await remote
    .getByText(/Take a photo from the path/)
    .first()
    .waitFor();
  await cue(4, "SAVED", "Both browsers now have the same three activities.");
  assert.equal(await paper.locator("li").count(), 3);
  assert.equal(await remote.locator("li").count(), 3);
  await pause(2300);
  await shot.locator("main p").evaluate((el) => {
    el.textContent = "Field guide saved and shared.";
  });
  await card(1);
  await pause(2250);
  await film.close();
  await partner.close();
  assert.deepEqual(errors, []);
  return video;
}

async function verify(path) {
  const ctx = await context();
  await ctx.route(base + "/clip", (route) =>
    route.fulfill({ contentType: "video/webm", path }),
  );
  await ctx.route(base + "/player", (route) =>
    route.fulfill({
      contentType: "text/html",
      body: '<video muted src="/clip"></video>',
    }),
  );
  const page = await ctx.newPage();
  await page.goto(base + "/player");
  const result = await page.locator("video").evaluate(async (video) => {
    video.playbackRate = 4;
    await video.play();
    await new Promise((resolve, reject) => {
      video.onended = resolve;
      video.onerror = () => reject(new Error("Playback failed"));
      setTimeout(() => reject(new Error("Playback timeout")), 45000);
    });
    return [
      video.currentTime,
      video.videoWidth,
      video.videoHeight,
      video.getVideoPlaybackQuality().totalVideoFrames,
    ];
  });
  assert.ok(
    result[0] > 20 &&
      result[1] === size.width &&
      result[2] === size.height &&
      result[3] > 100,
  );
  console.log("Playback verified [seconds, width, height, frames]", result);
  await ctx.close();
}

try {
  const video = await record();
  await verify(await video.path());
  await video.saveAs(destination);
  console.log(destination);
} catch (error) {
  console.error(error);
  process.exitCode = 1;
} finally {
  await browser.close();
  server.closeAllConnections();
  server.close();
  await app.close();
}
