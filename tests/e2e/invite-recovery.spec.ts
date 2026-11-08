import { randomUUID } from "node:crypto";
import { database, identity, member, owner } from "../database";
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

test("a committed invitation with a lost response recovers after reload through the actual SQL contract", async ({
  page,
}) => {
  const sql = await database();
  try {
    await sql.query(
      "update auth.users set email='bob@example.com' where id=$1",
      [member],
    );
    await identity(sql, owner);
    await sql.query(
      "select public.create_room('abcdefgh','Recovered invitation',$1)",
      [randomUUID()],
    );
    const invitation = await sql.query<{ value: { token: string } }>(
      "select public.create_room_invite('abcdefgh','bob@example.com') as value",
    );
    const token = invitation.rows[0].value.token;
    const db = backend();
    db.rooms.set("abcdefgh", {
      title: "Recovered invitation",
      password: randomUUID(),
      owner,
    });
    await db.attach(page);
    let acceptances = 0;
    await page.route("**/rest/v1/rpc/accept_room_invite", async (route) => {
      if (route.request().method() === "OPTIONS") return route.fallback();
      acceptances++;
      await identity(sql, member);
      await sql.exec("set role authenticated");
      const accepted = await sql.query<{ value: unknown }>(
        "select public.accept_room_invite($1) as value",
        [route.request().postDataJSON().p_token],
      );
      await sql.exec("reset role");
      if (acceptances === 1) return route.abort("failed");
      return route.fulfill({
        status: 200,
        contentType: "application/json",
        headers: { "Access-Control-Allow-Origin": new URL(page.url()).origin },
        body: JSON.stringify(accepted.rows[0].value),
      });
    });
    await signIn(page, "bob@example.com");
    await page.goto(`/?inviteToken=${token}`);
    await expect(page.locator("p[role=alert]")).toContainText(/fetch/i);
    expect(acceptances).toBe(1);
    await page.reload();
    await expect(page.getByLabel("Document content")).toBeEnabled();
    await expect(page).toHaveURL(/\/$/);
    expect(acceptances).toBe(2);
    const grants = await sql.query(
      "select * from public.room_members where user_id=$1",
      [member],
    );
    const joins = await sql.query(
      "select * from public.room_changelog where action='member_joined'",
    );
    expect(grants.rows.length).toBe(1);
    expect(joins.rows.length).toBe(1);
  } finally {
    await sql.close();
  }
});
