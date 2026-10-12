import { expect, test, type Page } from "@playwright/test";
import { backend, signIn } from "./backend";

async function readyRoom(page: Page) {
  const db = backend();
  await db.attach(page);
  await signIn(page);
  await page.getByLabel("Room name").fill("Invitation drain");
  await page.getByRole("button", { name: "Create private room" }).click();
  await expect(
    page.getByText("Saved in Supabase", { exact: true }),
  ).toBeVisible();
}

async function heldBatch(page: Page, failLast = false) {
  const sent: string[] = [];
  let release = () => {};
  const gate = new Promise<void>((resolve) => {
    release = resolve;
  });
  await page.route("**/api/invites/email", async (route) => {
    const email = route.request().postDataJSON().email as string;
    sent.push(email);
    if (email === "bob@example.com") await gate;
    await route.fulfill({
      status: failLast && email === "bob@example.com" ? 502 : 200,
      contentType: "application/json",
      body: JSON.stringify(
        failLast && email === "bob@example.com"
          ? {
              error:
                "Delivery status is unknown. Check with the recipient before retrying.",
            }
          : { sent: true },
      ),
    });
  });
  await page.getByRole("button", { name: "Room access", exact: true }).click();
  await page
    .getByLabel("Add people")
    .fill("alice@example.com, bob@example.com");
  await page.getByRole("button", { name: "Send invites", exact: true }).click();
  await expect.poll(() => sent.length).toBe(2);
  return { sent, release };
}

test("native close guards a sequential invitation batch and cancelled close preserves its results", async ({
  browser,
}) => {
  const context = await browser.newContext();
  let release = () => {};
  try {
    const page = await context.newPage();
    await readyRoom(page);
    const batch = await heldBatch(page);
    release = batch.release;
    const warning = page.waitForEvent("dialog");
    await page.close({ runBeforeUnload: true });
    const dialog = await warning;
    expect(dialog.type()).toBe("beforeunload");
    await dialog.dismiss();
    expect(page.isClosed()).toBe(false);
    release();
    await expect(
      page.getByText("2 invites sent.", { exact: true }),
    ).toBeVisible();
    expect(batch.sent).toEqual(["alice@example.com", "bob@example.com"]);
    let dialogs = 0;
    page.on("dialog", async (unexpected) => {
      dialogs++;
      await unexpected.dismiss();
    });
    await page.close({ runBeforeUnload: true });
    await expect.poll(() => page.isClosed()).toBe(true);
    expect(dialogs).toBe(0);
  } finally {
    release();
    await context.close();
  }
});

for (const action of ["leave", "signout"] as const) {
  test(`${action} drains all sequential invitations before leaving the workspace`, async ({
    page,
  }) => {
    await readyRoom(page);
    const batch = await heldBatch(page);
    try {
      await page.getByRole("button", { name: "Close", exact: true }).click();
      if (action === "leave") await page.locator("a.brand").click();
      else
        await page
          .getByRole("button", { name: "Sign out", exact: true })
          .first()
          .click();
      await expect(
        page.getByRole("button", { name: "Sign out", exact: true }).first(),
      ).toBeDisabled();
      await expect(page.getByLabel("Document content")).toBeVisible();
      expect(batch.sent).toEqual(["alice@example.com", "bob@example.com"]);
      batch.release();
      await expect(
        page.getByRole("button", {
          name: action === "leave" ? "Create private room" : "Sign in",
          exact: true,
        }),
      ).toBeVisible();
      expect(batch.sent).toEqual(["alice@example.com", "bob@example.com"]);
    } finally {
      batch.release();
    }
  });
}

test("an ambiguous invitation outcome interrupts signout and keeps partial delivery results visible", async ({
  page,
}) => {
  await readyRoom(page);
  const batch = await heldBatch(page, true);
  try {
    await page.getByRole("button", { name: "Close", exact: true }).click();
    await page
      .getByRole("button", { name: "Sign out", exact: true })
      .first()
      .click();
    await expect(
      page.getByRole("button", { name: "Sign out", exact: true }).first(),
    ).toBeDisabled();
    batch.release();
    await expect(
      page.getByRole("dialog", { name: "Share room access" }),
    ).toBeVisible();
    await expect(page.getByText(/1 sent\. bob@example.com:/)).toContainText(
      "Delivery status is unknown",
    );
    await expect(
      page.getByText(
        "Some invitations were not confirmed. Review the delivery results before leaving.",
        { exact: true },
      ),
    ).toBeVisible();
    await expect(page.getByLabel("Document content")).toBeVisible();
    expect(batch.sent).toEqual(["alice@example.com", "bob@example.com"]);
  } finally {
    batch.release();
  }
});
