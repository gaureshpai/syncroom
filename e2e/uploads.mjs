import { fork } from "node:child_process";
import { once } from "node:events";
import { mkdtempSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { expect, test } from "playwright/test";

/** What the upload tests share. Each spec file runs its own server. */
export const editor = '[aria-label="Document body"]';
// The editor puts empty images of its own beside a picture.
export const pictures = editor + " img[data-file]";
export let base;
export function serve() {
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
  test.afterAll(async () => {
    if (!server?.connected) return;
    const stop = once(server, "exit");
    server.send("stop");
    await stop;
  });
}

export const button = (page, name) =>
  page.getByRole("button", { name, exact: typeof name === "string" });
export const saved = (page, timeout = 15000) =>
  expect(page.getByRole("status")).toContainText("Saved", { timeout });
export async function account(page, name) {
  await page.goto(base);
  await button(page, "Create account").click();
  await page.locator("[name=name]").fill(name);
  await page.locator("[name=email]").fill(name + "@example.org");
  await page.locator("[name=password]").fill("test-only-password");
  await button(page, "Create account").click();
  await expect(button(page, /New document/)).toBeVisible();
}
export async function invite(owner, guest, role) {
  await button(owner, "Share").click();
  await owner.getByLabel("Invitation access").selectOption(role);
  await button(owner, "Create invite link").click();
  const link = await owner.getByLabel("Invitation link").inputValue();
  await button(owner, "Close").click();
  await guest.goto(link);
}
