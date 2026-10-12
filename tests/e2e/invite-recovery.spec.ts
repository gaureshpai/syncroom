import { expect, type Page, test } from "@playwright/test";
import { backend, signIn } from "./backend";

async function signInWithoutNavigation(page: Page, email: string) {
  await page.getByLabel("Email address", { exact: true }).fill(email);
  await page.getByLabel("Password", { exact: true }).fill("password123");
  await page.getByRole("button", { name: "Sign in", exact: true }).click();
}

test("a successful invitation retry clears the wrong-account notice across later sign-ins", async ({
  page,
}) => {
  const db = backend();
  await db.attach(page);
  let acceptances = 0;
  await page.route("**/rest/v1/rpc/accept_room_invite", async (route) => {
    if (route.request().method() === "OPTIONS") return route.fallback();
    acceptances++;
    if (acceptances > 1) return route.fallback();
    return route.fulfill({
      status: 400,
      contentType: "application/json",
      headers: { "Access-Control-Allow-Origin": new URL(page.url()).origin },
      body: JSON.stringify({
        code: "P0001",
        message: "Invitation belongs to another email address",
      }),
    });
  });
  await signIn(page, "alice@example.com");
  await page.goto("/?inviteToken=retry-token");
  await expect(
    page.getByText("Invitation belongs to another email address", {
      exact: true,
    }),
  ).toBeVisible();
  await page.evaluate(() => {
    (window as unknown as { mountMarker: string }).mountMarker =
      "same-document";
  });
  await page.getByRole("button", { name: "Sign out", exact: true }).click();
  await signInWithoutNavigation(page, "bob@example.com");
  await expect(page.getByLabel("Document content")).toBeEnabled();
  await expect(page).toHaveURL(/\/$/);
  await page
    .getByRole("button", { name: "Sign out", exact: true })
    .first()
    .click();
  await signInWithoutNavigation(page, "bob@example.com");
  await expect(
    page.getByRole("button", { name: "Create private room" }),
  ).toBeVisible();
  await expect(
    page.getByText("Invitation belongs to another email address", {
      exact: true,
    }),
  ).toHaveCount(0);
  expect(acceptances).toBe(2);
  expect(
    await page.evaluate(
      () => (window as unknown as { mountMarker: string }).mountMarker,
    ),
  ).toBe("same-document");
});

test("a failed post-acceptance snapshot retries without consuming the invitation again", async ({
  page,
}) => {
  const db = backend();
  await db.attach(page);
  let acceptances = 0;
  let failSnapshot = false;
  await page.route("**/rest/v1/rpc/accept_room_invite", async (route) => {
    if (route.request().method() === "OPTIONS") return route.fallback();
    acceptances++;
    if (acceptances > 1) {
      return route.fulfill({
        status: 400,
        contentType: "application/json",
        headers: { "Access-Control-Allow-Origin": new URL(page.url()).origin },
        body: JSON.stringify({
          code: "P0001",
          message: "Invitation already used",
        }),
      });
    }
    failSnapshot = true;
    return route.fallback();
  });
  await page.route("**/rest/v1/rpc/get_room_snapshot", async (route) => {
    if (route.request().method() === "OPTIONS" || !failSnapshot)
      return route.fallback();
    failSnapshot = false;
    return route.fulfill({
      status: 503,
      contentType: "application/json",
      headers: { "Access-Control-Allow-Origin": new URL(page.url()).origin },
      body: JSON.stringify({
        message: "Temporary invitation snapshot failure",
      }),
    });
  });
  await signIn(page, "alice@example.com");
  await page.goto("/?inviteToken=one-time-token");
  await expect(
    page.getByText("Temporary invitation snapshot failure", { exact: true }),
  ).toBeVisible();
  await page.getByRole("button", { name: "Sign out", exact: true }).click();
  await signInWithoutNavigation(page, "alice@example.com");
  await expect(page.getByLabel("Document content")).toBeEnabled();
  await expect(page).toHaveURL(/\/$/);
  expect(acceptances).toBe(1);
});

test("incomplete callbacks report a recoverable error and remove URL credentials", async ({
  page,
}) => {
  const db = backend();
  await db.attach(page);
  await page.goto("/?inviteToken=preserved#access_token=incomplete");
  await expect(
    page.getByText("Sign-in link is incomplete. Request a new link.", {
      exact: true,
    }),
  ).toBeVisible();
  await expect(page).toHaveURL(/\/\?inviteToken=preserved$/);
  await signInWithoutNavigation(page, "alice@example.com");
  await expect(page.getByLabel("Document content")).toBeEnabled();
});
