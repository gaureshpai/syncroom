import { createHash } from "node:crypto";
import { expect, test } from "@playwright/test";
import { backend } from "./backend";

test("Google returns through PKCE once and resumes this tab's private invitation", async ({
  page,
  baseURL,
}) => {
  await backend().attach(page);
  let authorization: URL | undefined;
  let exchanges = 0;
  let matched = false;
  page.on("request", (req) => {
    if (
      req.method() !== "POST" ||
      !req.url().includes("/auth/v1/token?grant_type=pkce")
    )
      return;
    exchanges++;
    const { auth_code, code_verifier } = req.postDataJSON();
    matched =
      auth_code === "fixture" &&
      !!code_verifier &&
      createHash("sha256").update(code_verifier).digest("base64url") ===
        authorization?.searchParams.get("code_challenge");
  });
  await page.route(/\/auth\/v1\/authorize\?/, (route) => {
    authorization = new URL(route.request().url());
    return route.fulfill({
      status: 302,
      headers: { location: baseURL + "/?code=fixture" },
    });
  });
  await page.goto("/?inviteToken=private-fixture&next=untrusted");
  await expect(
    page.getByRole("button", { name: "Continue with Google" }),
  ).toBeVisible();
  await test.info().attach("desktop", {
    body: await page.screenshot({ fullPage: true }),
    contentType: "image/png",
  });
  await page.getByRole("button", { name: "Continue with Google" }).click();
  await expect(page.getByLabel("Document content")).toBeEnabled();
  expect(authorization?.searchParams.get("provider")).toBe("google");
  expect(authorization?.searchParams.get("redirect_to")).toBe(baseURL + "/");
  expect(authorization?.searchParams.has("skip_http_redirect")).toBe(false);
  expect(authorization?.href).not.toMatch(/private-fixture|untrusted/);
  expect(exchanges).toBe(1);
  expect(matched).toBe(true);
  await expect(page).toHaveURL(baseURL + "/");
});

test("mobile cancellation scrubs provider errors and keeps email recovery available", async ({
  page,
  baseURL,
}) => {
  await page.setViewportSize({ width: 320, height: 720 });
  await backend().attach(page);
  await page.route(/\/auth\/v1\/authorize\?/, (route) =>
    route.fulfill({
      status: 302,
      headers: {
        location:
          baseURL + "/#error=access_denied&error_description=private-fixture",
      },
    }),
  );
  await page.goto("/");
  const google = page.getByRole("button", { name: "Continue with Google" });
  await expect(google).toBeVisible();
  await test.info().attach("mobile", {
    body: await page.screenshot({ fullPage: true }),
    contentType: "image/png",
  });
  expect(
    await page.evaluate(() => document.documentElement.scrollWidth),
  ).toBeLessThanOrEqual(320);
  await google.click();
  await expect(page.getByRole("main").getByRole("alert")).toContainText(
    "Sign-in was cancelled",
  );
  await expect(page.locator("body")).not.toContainText("private-fixture");
  await expect(page).toHaveURL(baseURL + "/");
  await page.getByText("Forgot password?").click();
  await page.getByLabel("Email address").fill("user@example.invalid");
  const req = page.waitForRequest(
    (r) => r.method() === "POST" && r.url().includes("/auth/v1/recover"),
  );
  await page.getByRole("button", { name: "Send reset link" }).click();
  await expect(page.getByText("Check your email")).toBeVisible();
  expect(new URL((await req).url()).searchParams.get("redirect_to")).toBe(
    baseURL + "/?type=recovery",
  );
});

test("invalid passwords never enroll users and signup requires an explicit choice", async ({
  page,
}) => {
  await backend().attach(page);
  let signups = 0;
  await page.route(/\/auth\/v1\/token\?/, (r) =>
    r.fulfill({ status: 400, json: { message: "Invalid login credentials" } }),
  );
  await page.route(/\/auth\/v1\/signup/, (r) => {
    signups++;
    return r.fulfill({ json: { id: "synthetic", identities: [{}] } });
  });
  await page.goto("/");
  await page.getByLabel("Email address").fill("user@example.invalid");
  await page.getByLabel("Password", { exact: true }).fill("invalid-fixture");
  await page.getByRole("button", { name: "Sign in", exact: true }).click();
  await expect(page.getByRole("main").getByRole("alert")).toContainText(
    "Invalid login credentials",
  );
  expect(signups).toBe(0);
  await page.getByRole("button", { name: "Create account" }).click();
  await page.getByLabel("Password", { exact: true }).fill("new-fixture");
  await page.getByRole("button", { name: "Create account" }).click();
  await expect(page.getByText("Check your email")).toBeVisible();
  expect(signups).toBe(1);
});
