import { fork } from "node:child_process";
import { once } from "node:events";
import { mkdtempSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { expect, test } from "playwright/test";
import { reconcile } from "../scripts/reconcile-devices.mjs";
import { collaboration } from "../scripts/collaboration.mjs";

let base = process.env.SYNCROOM_TEST_URL;
let server;
const peerPages = new Set();
async function peerPage(browser) {
  const peer = await browser.newPage();
  peerPages.add(peer);
  return peer;
}
test.afterEach(async () => {
  await Promise.all([...peerPages].map((page) => page.close()));
  peerPages.clear();
});
test.beforeAll(async () => {
  if (base) {
    expect(base).toMatch(/^http:\/\/127\.0\.0\.1:\d+$/);
  } else {
    server = fork(new URL("../scripts/test-server.mjs", import.meta.url), [], {
      windowsHide: true,
      env: {
        ...process.env,
        NEXT_TELEMETRY_DISABLED: "1",
        SYNCROOM_DB: join(
          mkdtempSync(join(tmpdir(), "syncroom-e2e-")),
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
  }
  const health = await fetch(base + "/api/health", { redirect: "error" });
  const report = await health.json();
  if (process.env.SYNCROOM_TEST_URL) {
    // Loopback alone could also be a real local workspace.
    expect(process.env.SYNCROOM_TEST_INSTANCE).toMatch(
      /^syncroom-test-[a-f0-9-]{36}$/,
    );
    expect(report.testInstance).toBe(process.env.SYNCROOM_TEST_INSTANCE);
  }
  expect(report).toMatchObject({
    status: "ok",
    persistence: "sqlite",
  });
});
test.afterAll(async () => {
  if (server?.connected) {
    const stop = once(server, "exit");
    server.send("stop");
    await stop;
  }
});
const editor = '[aria-label="Document body"]';
const button = (p, name) =>
  p.getByRole("button", { name, exact: typeof name === "string" });
const saved = (p) => expect(p.getByRole("status")).toContainText("Saved");
async function account(page, name, login = false) {
  await page.goto(base);
  if (!login) {
    await button(page, "Create account").click();
    await page.locator("[name=name]").fill(name);
  }
  await page.locator("[name=email]").fill(name + "@example.org");
  await page.locator("[name=password]").fill("test-only-password");
  await button(page, login ? "Sign in" : "Create account").click();
  await expect(button(page, /New document/)).toBeVisible();
  return page;
}
async function create(page, title, password = "") {
  await button(page, /New document/).click();
  await page.locator("[name=title]").fill(title);
  if (password) await page.locator("[name=password]").fill(password);
  await button(page, "Create document").click();
  await expect(page.locator(editor)).toBeEditable();
  await saved(page);
  return new URL(page.url()).searchParams.get("room");
}
async function invite(owner, guest, role) {
  await button(owner, "Share").click();
  await owner.getByLabel("Invitation access").selectOption(role);
  await button(owner, "Create invite link").click();
  const link = await owner.getByLabel("Invitation link").inputValue();
  expect(new URL(link).origin).toBe(base);
  await button(owner, "Close").click();
  await guest.goto(link);
  await expect(guest.locator(editor)).toHaveAttribute(
    "contenteditable",
    role === "viewer" ? "false" : "true",
  );
  return link;
}
async function insert(page, text) {
  await page.locator(editor).click();
  await page.keyboard.press("Control+End");
  await page.keyboard.insertText(text);
  await expect(page.locator(editor)).toContainText(text);
}
test("public information works without authentication", async ({ page }) => {
  await page.goto(base + "/about");
  await expect(page.getByRole("heading", { level: 1 })).toContainText(
    "Syncroom",
  );
  for (const name of ["Privacy", "Terms", "About"]) {
    await page.getByRole("link", { name, exact: true }).click();
    await expect(page).toHaveURL(base + "/" + name.toLowerCase());
    await expect(page.getByRole("heading", { level: 1 })).toBeVisible();
  }
});

test("obsolete sign-in links are scrubbed before any room action", async ({
  page,
}) => {
  const actions = [];
  page.on("request", (req) => {
    if (req.url() === base + "/api/local") actions.push(req.postData());
  });
  for (const suffix of [
    "?code=fixture&invite=old",
    "#access_token=fixture&refresh_token=other",
    "?type=recovery",
    "#error=expired&error_description=fixture",
    "?error_code=access_denied",
  ]) {
    await page.goto("about:blank");
    await page.goto(base + "/" + suffix);
    await expect(page.getByText(/older sign-in or recovery/)).toBeVisible();
    await expect(page).toHaveURL(base + "/");
  }
  expect(actions).toEqual([]);
  await button(page, "Open Syncroom").click();
  await expect(button(page, "Sign in")).toBeVisible();
});

test("legacy APIs fail closed and local text recovery needs explicit edits", async ({
  page,
  request,
}) => {
  for (const [method, path] of [
    ["GET", "rooms/old"],
    ["PUT", "rooms/old"],
    ["GET", "rooms/old/updates"],
    ["POST", "rooms/old/updates"],
    ["POST", "invites/email"],
  ]) {
    const res = await request.fetch(base + "/api/" + path, { method });
    expect(res.status()).toBe(410);
    expect(res.headers()["cache-control"]).toContain("no-store");
  }
  await page.goto(base + "/?inviteToken=expired");
  await expect(page.getByText(/older invitation/)).toBeVisible();
  await expect(page).toHaveURL(base + "/");
  await account(page, "compare");
  await create(page, "Comparison");
  await insert(page, "Server copy");
  await saved(page);
  await button(page, "Compare draft").click();
  const file = page.getByLabel("Local text export");
  await file.setInputFiles({
    name: "draft.txt",
    mimeType: "text/plain",
    buffer: Buffer.from("Unsaved 🌎"),
  });
  await expect(
    page.getByRole("textbox", { name: "Local draft", exact: true }),
  ).toHaveValue("Unsaved 🌎");
  await expect(page.getByText(/Text differs/)).toBeVisible();
  await file.setInputFiles({
    name: "broken.txt",
    mimeType: "text/plain",
    buffer: Buffer.from([255]),
  });
  await expect(page.getByText(/Choose a valid UTF/)).toBeVisible();
  await button(page, "Close comparison").click();
  await page.reload();
  await expect(page.locator(editor)).toHaveText("Server copy");
});

test("saved text survives reload, logout, login and dashboard reopen", async ({
  page,
}) => {
  await account(page, "restart");
  await create(page, "Restart witness");
  await insert(page, "Still here after restart");
  await saved(page);
  await page.reload();
  await expect(page.locator(editor)).toHaveText("Still here after restart");
  await button(page, "Account").click();
  await button(page, "Sign out").click();
  await expect(button(page, "Sign in")).toBeVisible();
  await account(page, "restart", true);
  await page.getByText("Restart witness", { exact: true }).click();
  await expect(page.locator(editor)).toHaveText("Still here after restart");
});
test("password admission, title refresh, room isolation and deletion", async ({
  page: a,
  browser,
}) => {
  const b = await peerPage(browser);
  await account(a, "writer");
  await account(b, "reader");
  await create(a, "Private draft");
  await insert(a, "Hidden content");
  await saved(a);
  await a.getByLabel("Back to documents").click();
  const code = await create(a, "Team", "room-pass");
  await button(b, "Join room").click();
  await b.locator("[name=roomId]").fill(code);
  await b.locator("[name=password]").fill("wrong");
  const submit = b
    .getByRole("dialog")
    .getByRole("button", { name: "Join room" });
  await submit.click();
  await expect(b.locator(".sr-error[role=alert]")).toContainText(/invalid/i);
  await b.locator("[name=password]").fill("room-pass");
  await submit.click();
  await expect(b.locator(editor)).toBeEditable();
  await expect(b.locator(editor)).toHaveText("");
  const title = a.getByLabel("Document title");
  await title.fill("Renamed team");
  await title.press("Enter");
  await expect(title).toHaveValue("Renamed team");
  await b.reload();
  await expect(b.getByLabel("Document title")).toHaveValue("Renamed team");
  await button(a, "Details").click();
  a.once("dialog", (d) => d.accept());
  await button(a, "Delete document").click();
  await expect(b.locator(editor)).toHaveCount(0);
  await expect(a.getByText("Private draft", { exact: true })).toBeVisible();
  await b.goto(base);
  await expect(b.getByText("No documents yet")).toBeVisible();
});
test("simultaneous offline replacements merge in both reconnect orders", async ({
  page: a,
  browser,
}) => {
  const b = await account(await peerPage(browser), "reviewer");
  const c = await account(await peerPage(browser), "observer");
  await account(a, "author");
  await create(a, "Concurrent changes");
  await invite(a, b, "editor");
  await invite(a, c, "viewer");
  await insert(a, "Initial text");
  await expect(c.locator(editor)).toContainText("Initial text");
  await collaboration({ a, b, c, editor });
});
test("one-use invitation, comments, resolution and viewer boundaries", async ({
  page: a,
  browser,
}) => {
  await account(a, "owner");
  const b = await account(await peerPage(browser), "viewer");
  const outsider = await account(await peerPage(browser), "outsider");
  await create(a, "Comments");
  const link = await invite(a, b, "viewer");
  await outsider.goto(link);
  await expect(outsider.locator(".sr-error[role=alert]")).toContainText(
    /expired|already been used/i,
  );
  await expect(outsider.locator(editor)).toHaveCount(0);
  for (const p of [a, b]) await button(p, "Comments").click();
  await expect(b.getByLabel("Add a comment")).toHaveCount(0);
  await a.getByLabel("Add a comment").fill("Check this line");
  await button(a, "Comment").click();
  await expect(b.getByText("Check this line")).toBeVisible();
  await expect(button(b, "Resolve")).toHaveCount(0);
  await button(a, "Resolve").click();
  await expect(b.getByText("No comments yet.")).toBeVisible();
  await b.reload();
  await button(b, "Comments").click();
  await expect(b.getByText("No comments yet.")).toBeVisible();
});
test("editors can resolve their own comments, and the owner anyone's", async ({
  page: a,
  browser,
}) => {
  await account(a, "note-owner");
  const b = await account(await peerPage(browser), "note-editor");
  await create(a, "Comment authors");
  await invite(a, b, "editor");
  for (const p of [a, b]) await button(p, "Comments").click();
  await a.getByLabel("Add a comment").fill("From the owner");
  await button(a, "Comment").click();
  await expect(b.getByText("From the owner")).toBeVisible();
  await expect(button(b, "Resolve")).toHaveCount(0);
  await b.getByLabel("Add a comment").fill("From the editor");
  await button(b, "Comment").click();
  await expect(button(b, "Resolve")).toHaveCount(1);
  await expect(a.getByText("From the editor")).toBeVisible();
  await expect(button(a, "Resolve")).toHaveCount(2);
  await button(b, "Resolve").click();
  await expect(a.getByText("From the editor")).toHaveCount(0);
  await expect(a.getByText("From the owner")).toBeVisible();
});
test("previous account's offline edits stay private until that account returns", async ({
  page,
}) => {
  await account(page, "first");
  await create(page, "Offline draft");
  const url = page.url();
  await page.context().setOffline(true);
  await insert(page, "pending draft");
  await expect(page.getByRole("status")).toContainText("Offline");
  await page.goto("about:blank");
  await page.context().setOffline(false);
  await page.context().clearCookies();
  await account(page, "second");
  await page.goto(url);
  await expect(page.locator(".sr-error[role=alert]")).toContainText(
    /unavailable|revoked/i,
  );
  await expect(page.locator(editor)).toHaveCount(0);
  await page.context().clearCookies();
  await account(page, "first", true);
  await page.goto(url);
  await expect(page.locator(editor)).toHaveText("pending draft");
  await saved(page);
  await page.reload();
  await expect(page.locator(editor)).toHaveText("pending draft");
});

/** A disconnected HTTP response does not prove a request never reached
 * PostgreSQL or SQLite. Fence the writer before creating an unsent draft. */
async function disconnectWriter(page) {
  // Chromium can deliver a loopback POST even if Playwright reports it
  // aborted. Fail before fetch for a strictly unsent draft. The in-flight
  // tests below separately forward requests through the real server.
  await page.evaluate(() => {
    const send = window.fetch;
    window.fetch = (input, init) => {
      const url = input instanceof Request ? input.url : input;
      if (new URL(url, location.href).pathname === "/api/local")
        return Promise.reject(new TypeError("Offline test transport"));
      return send.call(window, input, init);
    };
    window.restoreWriter = () => {
      window.fetch = send;
      delete window.restoreWriter;
    };
  });
  await page.context().setOffline(true);
  return async () => {
    await page.evaluate(() => window.restoreWriter?.());
    await page.context().setOffline(false);
  };
}

async function setRole(owner, member, role) {
  const select = owner.getByLabel("Access for " + member);
  const committed = owner.waitForResponse(
    (response) =>
      response.url() === base + "/api/local" &&
      response.request().method() === "POST" &&
      response.request().postDataJSON()?.action === "access" &&
      response.request().postDataJSON()?.role === role,
  );
  await select.selectOption(role);
  expect((await committed).ok()).toBe(true);
  await expect(select).toHaveValue(role);
}

// Hold either side of the real HTTP transaction. A success response is
// generated after SQLite COMMIT. Its arrival in the editor may be much later.
for (const scenario of ["acknowledged", "revoked", "lost response"]) {
  const accepted = scenario !== "revoked";
  const lost = scenario === "lost response";
  test(`in-flight downgrade: ${lost ? "commit, lose response, retain until regrant" : accepted ? "commit before role change, delay acknowledgement" : "role change before write, preserve draft"}`, async ({
    page,
    browser,
  }) => {
    const owner = await account(
      await peerPage(browser),
      lost ? "lostowner" : accepted ? "earlyowner" : "lateowner",
    );
    const member = lost
      ? "lostwriter"
      : accepted
        ? "earlywriter"
        : "latewriter";
    await account(page, member);
    await create(owner, "In flight");
    await invite(owner, page, "editor");
    await button(owner, "Share").click();
    const draft = accepted ? "Already committed" : "Still pending";
    const serverText = accepted ? draft : "";
    const held = Promise.withResolvers();
    const release = Promise.withResolvers();
    const finished = Promise.withResolvers();
    const times = {};
    let captured = false;
    await page.route("**/api/local", async (route) => {
      const payload = route.request().postDataJSON();
      if (captured || payload.action !== "sync" || !payload.update)
        return route.continue();
      captured = true;
      try {
        times.clientSent = performance.now();
        if (!accepted) {
          held.resolve();
          await release.promise;
        }
        times.forwarded = performance.now();
        const response = await route.fetch();
        times.serverResponded = performance.now();
        if (accepted) {
          held.resolve();
          await release.promise;
        }
        times.responseReleased = performance.now();
        if (lost) await route.abort("failed");
        else await route.fulfill({ response });
        finished.resolve(response.status());
      } catch (error) {
        held.reject(error);
        finished.reject(error);
      }
    });
    await insert(page, draft);
    try {
      await held.promise;
      times.downgradeStarted = performance.now();
      await setRole(owner, member, "viewer");
      times.downgradeConfirmed = performance.now();
      await expect(owner.locator(editor)).toHaveText(serverText);
    } finally {
      release.resolve();
    }
    const status = await finished.promise;
    console.log(
      "in-flight HTTP boundaries (monotonic ms)",
      JSON.stringify({ ...times, status, lost }),
    );
    expect(status).toBe(accepted ? 200 : 403);
    expect(times.clientSent).toBeLessThanOrEqual(times.downgradeStarted);
    expect(times.responseReleased).toBeGreaterThanOrEqual(
      times.downgradeConfirmed,
    );
    if (accepted)
      expect(times.serverResponded).toBeLessThanOrEqual(times.downgradeStarted);
    else
      expect(times.forwarded).toBeGreaterThanOrEqual(times.downgradeConfirmed);
    const verifyViewer = async () => {
      await expect(page.getByRole("status")).toContainText(
        accepted && !lost
          ? "View only · Saved"
          : "View only · Local edits pending",
      );
      await expect(page.locator(editor)).toHaveAttribute(
        "contenteditable",
        "false",
      );
      await expect(page.locator(editor)).toHaveText(serverText);
      expect(
        await page.evaluate(() =>
          Object.keys(localStorage).some((k) =>
            k.startsWith("syncroom:outbox:"),
          ),
        ),
      ).toBe(!accepted || lost);
    };
    await verifyViewer();
    await page.reload();
    await verifyViewer();
    await expect(owner.locator(editor)).toHaveText(serverText);
    await setRole(owner, member, "editor");
    await expect(page.locator(editor)).toBeEditable();
    await expect(owner.locator(editor)).toHaveText(draft);
    await saved(page);
    await page.reload();
    await expect(page.locator(editor)).toHaveText(draft);
    expect(
      await page.evaluate(() =>
        Object.keys(localStorage).some((k) => k.startsWith("syncroom:outbox:")),
      ),
    ).toBe(false);
  });
}

test("storage failure and downgrade keep an exportable offline draft", async ({
  page,
  browser,
}) => {
  const owner = await account(await peerPage(browser), "draftowner");
  await account(page, "draftwriter");
  await create(owner, "Quota");
  await invite(owner, page, "editor");
  await page.evaluate(() => {
    const original = Storage.prototype.setItem;
    Storage.prototype.setItem = function (key, value) {
      if (key.startsWith("syncroom:outbox:"))
        throw new DOMException("Full", "QuotaExceededError");
      return original.call(this, key, value);
    };
  });
  const reconnect = await disconnectWriter(page);
  await insert(page, "Memory only");
  await expect(page.getByRole("status")).toContainText(
    "Offline · keep tab open",
  );
  await button(owner, "Share").click();
  await setRole(owner, "draftwriter", "viewer");
  const rejected = page.waitForResponse((response) => {
    if (response.url() !== base + "/api/local") return false;
    const data = response.request().postDataJSON();
    return data.action === "sync" && !!data.update;
  });
  await reconnect();
  expect((await rejected).status()).toBe(403);
  await expect(page.getByRole("status")).toContainText(
    "Not saved · local draft",
  );
  await expect(page.locator(editor)).toHaveAttribute(
    "contenteditable",
    "false",
  );
  await expect(page.locator(editor)).toHaveText("Memory only");
  const download = page.waitForEvent("download");
  await page.getByLabel("Download", { exact: true }).selectOption("txt");
  const stream = await (await download).createReadStream();
  const chunks = [];
  for await (const chunk of stream) chunks.push(chunk);
  expect(Buffer.concat(chunks).toString()).toBe("Memory only");
  await expect(owner.locator(editor)).toHaveText("");
  expect(
    await page.evaluate(
      () =>
        !window.dispatchEvent(new Event("beforeunload", { cancelable: true })),
    ),
  ).toBe(true);
});

test("regaining edit access replays valid slots and retains damaged ones", async ({
  page,
  browser,
}) => {
  const owner = await account(await peerPage(browser), "custodian");
  await account(page, "recoverer");
  await create(owner, "Damaged queue");
  await invite(owner, page, "editor");
  const url = page.url();
  const reconnect = await disconnectWriter(page);
  await insert(page, "first");
  await insert(page, " second");
  await expect(page.getByRole("status")).toContainText("Offline");
  const damaged = await page.evaluate(() => {
    const key = Object.keys(localStorage).find((k) =>
      k.startsWith("syncroom:outbox:"),
    );
    const id = key + ":damaged";
    localStorage.setItem(id, "!invalid!");
    return id;
  });
  await page.goto("about:blank");
  await button(owner, "Share").click();
  await setRole(owner, "recoverer", "viewer");
  // A live owner may be one poll behind. Read the persisted state afresh.
  await owner.reload();
  await saved(owner);
  await expect(owner.locator(editor)).toHaveText("");
  await button(owner, "Share").click();
  await reconnect();
  await page.goto(base);
  await expect(page.getByText(/Pending local edits in 1/)).toBeVisible();
  await page.goto(url);
  await expect(page.getByRole("status")).toContainText(
    "View only · Local edits pending",
  );
  await expect(page.locator(editor)).toHaveText("");
  await setRole(owner, "recoverer", "editor");
  await expect(page.getByRole("status")).toContainText("Check local edits");
  await expect(
    page.getByRole("alert").filter({ hasText: "could not be recovered" }),
  ).toBeVisible();
  await expect(owner.locator(editor)).toHaveText("first second");
  await page.reload();
  await expect(page.getByRole("status")).toContainText("Check local edits");
  await expect(page.locator(editor)).toHaveText("first second");
  expect(
    await page.evaluate(() =>
      Object.keys(localStorage).filter((k) => k.startsWith("syncroom:outbox:")),
    ),
  ).toEqual([damaged]);
});

test("offline report scopes records to the account and preserves the outbox", async ({
  page,
}) => {
  await account(page, "reporter");
  const roomId = await create(page, "Recovery report");
  const reconnect = await disconnectWriter(page);
  await insert(page, "Offline copy");
  await expect(page.getByRole("status")).toContainText("Offline");
  const original = await page.evaluate(() => {
    localStorage.setItem(
      "syncroom:outbox:another:private:other:0",
      "secret-other-account",
    );
    return Object.keys(localStorage)
      .filter((k) => k.startsWith("syncroom:outbox:"))
      .sort();
  });
  await button(page, "Details").click();
  await page.getByText("Offline recovery", { exact: true }).click();
  await page.getByLabel("Device label").fill("laptop");
  const download = page.waitForEvent("download");
  await button(page, "Export device report").click();
  const chunks = [];
  for await (const chunk of await (await download).createReadStream())
    chunks.push(chunk);
  const json = Buffer.concat(chunks).toString();
  expect(json).not.toContain("secret-other-account");
  const report = JSON.parse(json);
  expect(report.devices[0].evidence).toBe("pending");
  const expected = {
    account: report.account,
    roomId,
    origin: base,
    backend: "sqlite",
    deviceIds: ["laptop"],
  };
  expect(reconcile(report, expected).status).toBe("ready-for-manual-merge");
  expect(
    reconcile(report, { ...expected, deviceIds: ["laptop", "phone"] }).status,
  ).toBe("blocked");
  expect(
    await page.evaluate(() =>
      Object.keys(localStorage)
        .filter((k) => k.startsWith("syncroom:outbox:"))
        .sort(),
    ),
  ).toEqual(original);
  await button(page, "Close").click();
  await reconnect();
  await saved(page);
  await page.reload();
  await expect(page.locator(editor)).toHaveText("Offline copy");
});

test("an approaching size limit warns before editing stops", async ({
  page,
}) => {
  await account(page, "sizewarning");
  await create(page, "Capacity");
  await page.route("**/api/local", async (route) => {
    if (route.request().postDataJSON()?.action !== "sync")
      return route.continue();
    const response = await route.fetch();
    return route.fulfill({
      response,
      json: { ...(await response.json()), capacity: 0.81 },
    });
  });
  await expect(page.getByText(/Document near size limit/)).toBeVisible();
  await expect(page.locator(editor)).toBeEditable();
  await insert(page, "safe before the limit");
  await saved(page);
  await page.unroute("**/api/local");
  await page.reload();
  await expect(page.locator(editor)).toContainText("safe before the limit");
});

test("an oversized response preserves unsaved edits for recovery", async ({
  page,
}) => {
  await account(page, "limits");
  await create(page, "Limit test");
  await page.route("**/api/local", (route) => {
    const data = route.request().postDataJSON();
    return data.action === "sync" && data.update
      ? route.fulfill({
          status: 413,
          contentType: "text/plain",
          body: "Request too large",
        })
      : route.continue();
  });
  await insert(page, "unsaved draft");
  await expect(page.getByRole("status")).toContainText("Not saved");
  await expect(page.locator(editor)).toContainText("unsaved draft");
  await expect(page.locator(editor)).toHaveAttribute(
    "contenteditable",
    "false",
  );
  await page.unroute("**/api/local");
  await page.reload();
  await expect(page.locator(editor)).toContainText("unsaved draft");
  await saved(page);
});

async function openHistory(page) {
  await page
    .locator("summary")
    .filter({ hasText: /^File$/ })
    .click();
  await button(page, "Version history").click();
  await expect(page.getByLabel("Version name")).toBeEnabled();
}

test("named versions survive offline peers and lost restore responses without changing the source", async ({
  page: a,
  browser,
}) => {
  await account(a, "historyowner");
  const b = await account(await peerPage(browser), "historywriter");
  const roomId = await create(a, "Source");
  await invite(a, b, "editor");
  await insert(b, "Before");
  await expect(a.locator(editor)).toContainText("Before");
  await saved(b);
  await b.evaluate(() =>
    Object.defineProperty(crypto, "randomUUID", { value: undefined }),
  );
  await openHistory(b);
  await b.getByLabel("Version name").fill("Checkpoint");
  await button(b, "Save version").click();
  await expect(button(b, "Checkpoint")).toBeVisible();
  await button(b, "Close").click();
  const reconnect = await disconnectWriter(b);
  await insert(b, " offline");
  await insert(a, " later");
  await saved(a);
  await a.reload();
  await expect(a.locator(editor)).toContainText("later");
  await openHistory(a);
  await button(a, "Checkpoint").click();
  await expect(a.getByLabel("Text preview")).toHaveValue("Before");
  let created;
  await a.route("**/api/local", async (route) => {
    if (
      !created &&
      route.request().postDataJSON()?.action === "restoreVersion"
    ) {
      const response = await route.fetch();
      created = (await response.json()).roomId;
      return route.abort();
    }
    await route.continue();
  });
  await button(a, "Restore as private copy").click();
  await expect(a.locator("dialog [role=alert]")).toBeVisible();
  expect(created).toBeTruthy();
  await button(a, "Restore as private copy").click();
  const link = a.getByRole("link", { name: "Open restored copy" });
  await expect(link).toHaveAttribute("href", "/?room=" + created);
  const copy = await a.context().newPage();
  await copy.goto(base + "/?room=" + created);
  await expect(copy.locator(editor)).toHaveText("Before");
  await expect(copy.getByLabel("Document title")).toHaveValue("Copy of Source");
  await button(a, "Close").click();
  await reconnect();
  await expect(a.locator(editor)).toContainText("offline");
  await expect(b.locator(editor)).toContainText("later");
  await copy.reload();
  await expect(copy.locator(editor)).toHaveText("Before");
  const denied = async (data) =>
    expect(
      (
        await b.request.post(base + "/api/local", {
          headers: { Origin: base },
          data,
        })
      ).status(),
    ).toBe(403);
  await denied({ action: "room", roomId: created });
  await button(a, "Share").click();
  await setRole(a, "historywriter", "viewer");
  await expect(b.locator(editor)).toHaveAttribute("contenteditable", "false");
  for (const action of [
    "versions",
    "saveVersion",
    "previewVersion",
    "restoreVersion",
  ])
    await denied({ action, roomId });
  await b
    .locator("summary")
    .filter({ hasText: /^Edit$/ })
    .click();
  await button(b, "Find…").click();
  await expect(b.getByLabel("Find", { exact: true })).toBeVisible();
  await expect(b.getByLabel("Replace with")).toHaveCount(0);
});

test("rich TXT round trip and collaborative find and replace", async ({
  page: a,
  browser,
}) => {
  await account(a, "textowner");
  const b = await account(await peerPage(browser), "textreader");
  await create(a, "Round trip");
  await invite(a, b, "viewer");
  await insert(a, "Alpha 🌎");
  await a.keyboard.press("Enter");
  await a.keyboard.press("Enter");
  await a.keyboard.insertText("alpha");
  await a.keyboard.press("Shift+Enter");
  await a.keyboard.insertText("end");
  await expect(b.locator(editor)).toContainText("end");
  const pending = a.waitForEvent("download");
  await a.getByLabel("Download", { exact: true }).selectOption("txt");
  const chunks = [];
  for await (const chunk of await (await pending).createReadStream())
    chunks.push(chunk);
  const buffer = Buffer.concat(chunks);
  expect(buffer.toString()).toBe("Alpha 🌎\n\nalpha\nend");
  await button(a, "Compare draft").click();
  await a
    .getByLabel("Local text export")
    .setInputFiles({ name: "round.txt", mimeType: "text/plain", buffer });
  await expect(a.getByText(/Text matches/)).toBeVisible();
  await a.keyboard.press("Escape");
  await a.locator(editor).click();
  await a.keyboard.press("Control+f");
  await a.getByLabel("Find", { exact: true }).fill("alpha");
  await a.getByLabel("Replace with").fill("Beta");
  await button(a, "Replace all").click();
  await button(a, "Close find").click();
  await expect(b.locator(editor)).toHaveText(/Beta.*Beta/s);
  await saved(a);
  await a.reload();
  await expect(a.locator(editor)).toHaveText(/Beta.*Beta/s);
});

test("alternate host preserves drafts and only redirects automatically with an empty outbox", async ({
  page,
}) => {
  const canonical = "https://canonical.example";
  const child = fork(
    new URL("../scripts/live-server.mjs", import.meta.url),
    [],
    {
      windowsHide: true,
      env: {
        ...process.env,
        VERCEL_ENV: "production",
        TEST_CANONICAL_SITE: canonical,
        SYNCROOM_SITE_MODE: "editor",
        SYNCROOM_BACKEND: "supabase",
        SYNCROOM_CUTOVER: "confirmed",
        SUPABASE_URL: "http://127.0.0.1:54321",
        NEXT_PUBLIC_SUPABASE_URL: "http://127.0.0.1:54321",
        SUPABASE_PUBLISHABLE_KEY: "fixture",
        SYNCROOM_SUPABASE_SECRET_KEY: "fixture",
      },
    },
  );
  try {
    const [site] = await once(child, "message");
    const key = "syncroom:supabase:outbox:fixture:room:tab:1";
    await page.route(canonical + "/**", (r) =>
      r.fulfill({ body: "Destination", contentType: "text/html" }),
    );
    await page.addInitScript(
      ({ site, key }) => {
        if (location.origin === site && !sessionStorage.getItem("visited")) {
          sessionStorage.setItem("visited", "1");
          localStorage.setItem(key, "private-edit");
        }
      },
      { site, key },
    );
    await page.goto(site + "/?room=fixture");
    await expect(
      page.getByRole("link", { name: /Open Syncroom in/ }),
    ).toHaveAttribute("href", canonical + "/?room=fixture");
    expect(await page.evaluate((k) => localStorage.getItem(k), key)).toBe(
      "private-edit",
    );
    await page.evaluate((k) => localStorage.removeItem(k), key);
    await page.reload();
    await expect(page).toHaveURL(canonical + "/?room=fixture");
  } finally {
    child.kill();
  }
});

test("loading motion follows pending session and document navigation", async ({
  page,
}) => {
  const session = Promise.withResolvers();
  await page.route("**/api/local", async (route) => {
    if (route.request().postDataJSON()?.action === "session")
      await session.promise;
    await route.continue();
  });
  await page.goto(base);
  const loading = page.getByText("Opening Syncroom…", { exact: true });
  try {
    await expect(loading).toBeVisible();
    const motion = () =>
      loading.evaluate(
        (el) => el.parentElement.getAnimations({ subtree: true }).length,
      );
    await expect.poll(motion).toBeGreaterThan(0);
    await page.emulateMedia({ reducedMotion: "reduce" });
    await expect.poll(motion).toBe(0);
  } finally {
    session.resolve();
  }
  await expect(button(page, "Sign in")).toBeVisible();
  await expect(loading).toHaveCount(0);
  await page.emulateMedia({ reducedMotion: "no-preference" });
  await account(page, "motion");
  const id = await create(page, "Loading check");
  await page.goto(base);
  const room = page.getByRole("link", { name: /Loading check/ });
  await expect(room).toBeVisible();
  // Locator queries wait for navigation to commit, so observe the outgoing page.
  let shown = false;
  await page.exposeFunction("recordLoader", () => {
    shown = true;
  });
  await page.evaluate(() => {
    const observer = new MutationObserver(() => {
      for (const node of document.querySelectorAll('[role="status"]')) {
        if (
          node.textContent.includes("Opening Syncroom") &&
          node.getBoundingClientRect().height >= innerHeight
        ) {
          observer.disconnect();
          window.recordLoader();
          break;
        }
      }
    });
    observer.observe(document.body, { childList: true, subtree: true });
  });
  const hold = Promise.withResolvers();
  await page.route(
    (url) => url.searchParams.get("room") === id,
    async (route) => {
      await hold.promise;
      await route.continue();
    },
  );
  try {
    await room.click({ noWaitAfter: true });
    await expect.poll(() => shown, { timeout: 3000 }).toBe(true);
  } finally {
    hold.resolve();
  }
  await expect(page.locator(editor)).toBeEditable();
  await expect(loading).toHaveCount(0);
});

test("Compare draft stays inside the toolbar and stacks narrow panes", async ({
  page,
}) => {
  await account(page, "comparewidth");
  await create(page, "Long title ".repeat(10));
  for (const width of [1440, 768, 390, 320]) {
    await page.setViewportSize({ width, height: 820 });
    const trigger = button(page, "Compare draft");
    await expect(trigger).toBeVisible();
    expect(
      await trigger.evaluate((el) => {
        const rect = el.getBoundingClientRect(),
          next = el.parentElement
            .querySelector(".room-download")
            .getBoundingClientRect();
        return (
          el.scrollWidth <= el.clientWidth + 1 &&
          el.scrollHeight <= el.clientHeight + 1 &&
          rect.right <= next.left &&
          rect.right <= innerWidth
        );
      }),
    ).toBe(true);
    await trigger.click();
    const dialog = page.getByRole("dialog", { name: "Compare a local draft" });
    await dialog.getByLabel("Local text export").setInputFiles({
      name: "draft.txt",
      mimeType: "text/plain",
      buffer: Buffer.from("fixture"),
    });
    await expect(
      dialog.getByRole("textbox", { name: "Local draft", exact: true }),
    ).toHaveValue("fixture");
    expect(
      await dialog.evaluate((el) => {
        const [a, b] = Array.from(el.querySelectorAll("textarea"), (t) =>
          t.getBoundingClientRect(),
        );
        return (
          el.scrollWidth <= el.clientWidth + 1 &&
          (innerWidth <= 640 ? b.top >= a.bottom : b.left >= a.right)
        );
      }),
    ).toBe(true);
    await button(page, "Close comparison").click();
  }
});
