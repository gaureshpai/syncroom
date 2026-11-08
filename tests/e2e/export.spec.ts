import { readFile } from "node:fs/promises";
import { expect, test } from "@playwright/test";
import { backend, signIn } from "./backend";

for (const failedSave of [false, true]) {
  test(`download preserves the current Unicode text during a ${failedSave ? "failed" : "pending"} save`, async ({
    page,
  }) => {
    const db = backend();
    await db.attach(page);
    await signIn(page);
    await page.getByLabel("Room name").fill("Export notes");
    await page.getByRole("button", { name: "Create private room" }).click();
    await expect(
      page.getByText("Saved in Supabase", { exact: true }),
    ).toBeVisible();
    const stored = db.updates.length;
    const writes = db.failures.startedWrites;
    let release: () => void = () => {};
    const gate = new Promise<void>((resolve) => {
      release = resolve;
    });
    if (failedSave) db.failures.writes = 100;
    else db.failures.delayWrite = () => gate;
    const text = "Pending local notes\nಕನ್ನಡ 😀 <script>literal text</script>";
    try {
      const editor = page.getByLabel("Document content");
      await editor.fill(text);
      await expect
        .poll(() => db.failures.startedWrites)
        .toBeGreaterThan(writes);
      if (failedSave) await expect(editor).toBeDisabled();
      const downloadReady = page.waitForEvent("download");
      await page
        .getByRole("button", { name: "Download text", exact: true })
        .click();
      const download = await downloadReady;
      expect(download.suggestedFilename()).toBe("Export notes.txt");
      const path = await download.path();
      if (!path) throw new Error("Browser did not provide the downloaded file");
      expect(await readFile(path, "utf8")).toBe(text);
      await expect(editor).toHaveValue(text);
      await expect(page.getByRole("status")).toContainText(
        "shared save status is unchanged",
      );
      await expect(
        page.getByText("Saved in Supabase", { exact: true }),
      ).toHaveCount(0);
      expect(db.updates.length).toBe(stored);
      expect(db.failures.logoutRequests).toBe(0);
      if (!failedSave) {
        release();
        await expect(
          page.getByText("Saved in Supabase", { exact: true }),
        ).toBeVisible();
      }
    } finally {
      release();
    }
  });
}
