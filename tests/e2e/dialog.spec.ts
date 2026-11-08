import { expect, type Page, test } from "@playwright/test";
import { backend, signIn } from "./backend";

async function openWorkspace(page: Page) {
  const db = backend();
  await db.attach(page);
  await signIn(page);
  await page.getByLabel("Room name").fill("Keyboard dialog notes");
  await page.getByRole("button", { name: "Create private room" }).click();
  await expect(page.getByLabel("Document content")).toBeEnabled();
  return db;
}

for (const openerName of ["Learn the stack", "How it works"] as const) {
  test(`learning dialog traps keyboard focus and restores the ${openerName} opener`, async ({
    page,
  }) => {
    await openWorkspace(page);
    await page.evaluate(() => {
      document.body.style.overflow = "auto";
    });
    const opener = page.getByRole("button", { name: openerName, exact: true });
    await opener.focus();
    await page.keyboard.press("Enter");
    const dialog = page.getByRole("dialog", {
      name: "What happens when you type",
    });
    const close = dialog.getByRole("button", { name: "Close", exact: true });
    const back = dialog.getByRole("button", { name: "Back to document" });
    await expect(close).toBeFocused();
    await page.keyboard.press("Shift+Tab");
    await expect(back).toBeFocused();
    await page.keyboard.press("Tab");
    await expect(close).toBeFocused();
    // Programmatic focus must not escape into the document behind the dialog.
    await page
      .getByLabel("Document content")
      .evaluate((element) => element.focus());
    await expect(close).toBeFocused();
    expect(await page.evaluate(() => document.body.style.overflow)).toBe(
      "hidden",
    );
    await page.keyboard.press("Escape");
    await expect(dialog).toHaveCount(0);
    await expect(opener).toBeFocused();
    expect(await page.evaluate(() => document.body.style.overflow)).toBe(
      "auto",
    );
    await opener.press("Enter");
    await expect(close).toBeFocused();
    await dialog.getByRole("button", { name: "Back to document" }).click();
    await expect(opener).toBeFocused();
  });
}

test("share dialog skips disabled or hidden controls and keeps focus across form rerenders", async ({
  page,
}) => {
  await openWorkspace(page);
  const opener = page.getByRole("button", { name: "Room access", exact: true });
  await opener.click();
  const dialog = page.getByRole("dialog", { name: "Share room access" });
  const close = dialog.getByRole("button", { name: "Close", exact: true });
  await expect(close).toBeFocused();
  await dialog.evaluate((element) => {
    const disabled = document.createElement("button");
    disabled.textContent = "Disabled tab stop";
    disabled.disabled = true;
    const hidden = document.createElement("div");
    hidden.hidden = true;
    const hiddenButton = document.createElement("button");
    hiddenButton.textContent = "Hidden tab stop";
    hidden.append(hiddenButton);
    element.prepend(hidden, disabled);
  });
  await page.keyboard.press("Tab");
  const recipients = dialog.getByLabel("Add people");
  await expect(recipients).toBeFocused();
  await recipients.fill("person@example.com");
  await expect(recipients).toBeFocused();
  await page.keyboard.press("Shift+Tab");
  await expect(close).toBeFocused();
  await page.keyboard.press("Shift+Tab");
  await expect(
    dialog.getByRole("button", { name: "Copy room code and password" }),
  ).toBeFocused();
  await page.keyboard.press("Tab");
  await expect(close).toBeFocused();
  await page.keyboard.press("Escape");
  await expect(dialog).toHaveCount(0);
  await expect(opener).toBeFocused();
});

test("a composing Escape does not dismiss the share dialog", async ({
  page,
}) => {
  await openWorkspace(page);
  const opener = page.getByRole("button", { name: "Share room", exact: true });
  await opener.click();
  const dialog = page.getByRole("dialog", { name: "Share room access" });
  await expect(dialog).toBeVisible();
  await dialog.getByLabel("Add people").evaluate((input) => {
    input.focus();
    input.dispatchEvent(
      new KeyboardEvent("keydown", {
        key: "Escape",
        bubbles: true,
        cancelable: true,
        isComposing: true,
      }),
    );
  });
  await expect(dialog).toBeVisible();
  await dialog.getByRole("button", { name: "Close", exact: true }).click();
  await expect(dialog).toHaveCount(0);
  await expect(opener).toBeFocused();
});

test("an asynchronous invitation error can stack dialogs without escaping focus or unlocking scroll", async ({
  page,
}) => {
  await openWorkspace(page);
  await page.evaluate(() => {
    document.body.style.overflow = "auto";
  });
  let release: () => void = () => {};
  const gate = new Promise<void>((resolve) => {
    release = resolve;
  });
  let started = false;
  await page.route("**/api/invites/email", async (route) => {
    started = true;
    await gate;
    await route.fulfill({
      status: 502,
      contentType: "application/json",
      body: JSON.stringify({ error: "Delivery was not confirmed" }),
    });
  });
  try {
    await page
      .getByRole("button", { name: "Room access", exact: true })
      .click();
    const share = page.getByRole("dialog", { name: "Share room access" });
    await share.getByLabel("Add people").fill("bob@example.com");
    await share.getByRole("button", { name: "Send invites" }).click();
    await expect.poll(() => started).toBe(true);
    await share.getByRole("button", { name: "Close", exact: true }).click();
    await page.locator("a.brand").click();
    const opener = page.getByRole("button", {
      name: "Learn the stack",
      exact: true,
    });
    await opener.click();
    const learn = page.getByRole("dialog", {
      name: "What happens when you type",
    });
    await expect(
      learn.getByRole("button", { name: "Close", exact: true }),
    ).toBeFocused();
    release();
    await expect(page.getByRole("dialog")).toHaveCount(2);
    await expect(
      share.getByRole("button", { name: "Close", exact: true }),
    ).toBeFocused();
    await page.keyboard.press("Escape");
    await expect(share).toHaveCount(0);
    await expect(
      learn.getByRole("button", { name: "Close", exact: true }),
    ).toBeFocused();
    expect(await page.evaluate(() => document.body.style.overflow)).toBe(
      "hidden",
    );
    await page.keyboard.press("Escape");
    await expect(learn).toHaveCount(0);
    await expect(opener).toBeFocused();
    expect(await page.evaluate(() => document.body.style.overflow)).toBe(
      "auto",
    );
  } finally {
    release();
  }
});
