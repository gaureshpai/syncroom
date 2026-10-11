import { expect, test } from "@playwright/test";
import { backend, signIn } from "./backend";

for (const change of ["document", "title"] as const) {
  test(`native close warns about pending ${change} writes and stops warning after acknowledgement`, async ({
    browser,
  }) => {
    const context = await browser.newContext();
    const db = backend();
    let release: () => void = () => {};
    const gate = new Promise<void>((resolve) => {
      release = resolve;
    });
    try {
      const page = await context.newPage();
      await db.attach(page);
      await signIn(page);
      await page.getByLabel("Room name").fill("Unload regression");
      await page.getByRole("button", { name: "Create private room" }).click();
      await expect(
        page.getByText("Saved in Supabase", { exact: true }),
      ).toBeVisible();
      db.failures.delayWrite = () => gate;
      if (change === "document") {
        await page
          .getByLabel("Document content")
          .fill("Keep this pending document");
      } else {
        await page.getByLabel("Project name").fill("Keep this pending title");
        await page.getByLabel("Project name").press("Enter");
      }
      await expect.poll(() => db.failures.startedWrites).toBeGreaterThan(0);
      const dialogPromise = page.waitForEvent("dialog");
      await page.close({ runBeforeUnload: true });
      const dialog = await dialogPromise;
      expect(dialog.type()).toBe("beforeunload");
      await dialog.dismiss();
      expect(page.isClosed()).toBe(false);
      await expect(
        page.getByLabel(
          change === "document" ? "Document content" : "Project name",
        ),
      ).toHaveValue(
        change === "document"
          ? "Keep this pending document"
          : "Keep this pending title",
      );
      release();
      await expect(
        page.getByText("Saved in Supabase", { exact: true }),
      ).toBeVisible();
      let unexpectedDialogs = 0;
      page.on("dialog", async (unexpected) => {
        unexpectedDialogs++;
        await unexpected.dismiss();
      });
      await page.close({ runBeforeUnload: true });
      await expect.poll(() => page.isClosed()).toBe(true);
      expect(unexpectedDialogs).toBe(0);
    } finally {
      release();
      await context.close();
    }
  });
}

test("a hydrated room without pending writes closes without an unsaved warning", async ({
  browser,
}) => {
  const context = await browser.newContext();
  try {
    const page = await context.newPage();
    const db = backend();
    db.rooms.set("abcdefgh", {
      title: "Read only",
      password: "password123",
      owner: "owner",
    });
    await db.attach(page);
    await signIn(page);
    await page
      .getByRole("button", { name: "Join a room", exact: true })
      .click();
    await page.getByLabel("Room code").fill("abcdefgh");
    await page.getByLabel("Room password").fill("password123");
    await page.getByRole("button", { name: "Join private room" }).click();
    await expect(page.getByLabel("Document content")).toBeEnabled();
    expect(db.failures.startedWrites).toBe(0);
    let dialogs = 0;
    page.on("dialog", async (dialog) => {
      dialogs++;
      await dialog.dismiss();
    });
    await page.close({ runBeforeUnload: true });
    await expect.poll(() => page.isClosed()).toBe(true);
    expect(dialogs).toBe(0);
  } finally {
    await context.close();
  }
});
