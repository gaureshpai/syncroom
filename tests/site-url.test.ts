import assert from "node:assert/strict";
import { test } from "node:test";
import { siteUrl } from "../lib/site-url";
import { POST } from "../app/api/invites/email/route";

async function withEnv(
  values: Record<string, string | undefined>,
  run: () => void | Promise<void>,
) {
  const before = Object.fromEntries(
    Object.keys(values).map((key) => [key, process.env[key]]),
  );
  try {
    for (const [key, value] of Object.entries(values)) {
      if (value === undefined) delete process.env[key];
      else process.env[key] = value;
    }
    await run();
  } finally {
    for (const [key, value] of Object.entries(before)) {
      if (value === undefined) delete process.env[key];
      else process.env[key] = value;
    }
  }
}

test("server redirect configuration never falls back to localhost outside explicit development", async () => {
  await withEnv(
    {
      NEXT_PUBLIC_SITE_URL: "",
      VERCEL_URL: undefined,
      VERCEL_ENV: undefined,
      NODE_ENV: "production",
    },
    async () => {
      assert.throws(() => siteUrl(), /configuration is required/);
      assert.equal(
        siteUrl("https://actual-browser.example"),
        "https://actual-browser.example",
      );
      process.env.NEXT_PUBLIC_SITE_URL = "   ";
      assert.throws(() => siteUrl(), /configuration is required/);
      process.env.NEXT_PUBLIC_SITE_URL = "https://production.example/path";
      assert.equal(siteUrl(), "https://production.example");
    },
  );
  await withEnv(
    {
      NEXT_PUBLIC_SITE_URL: undefined,
      VERCEL_URL: "preview.example",
      VERCEL_ENV: "preview",
      NODE_ENV: "production",
    },
    async () => {
      assert.equal(siteUrl(), "https://preview.example");
      delete process.env.VERCEL_URL;
      assert.throws(() => siteUrl(), /configuration is required/);
    },
  );
  await withEnv(
    {
      NEXT_PUBLIC_SITE_URL: undefined,
      VERCEL_URL: undefined,
      VERCEL_ENV: undefined,
      NODE_ENV: "development",
    },
    async () => {
      assert.equal(siteUrl(), "http://localhost:3000");
      process.env.VERCEL_ENV = "production";
      assert.throws(() => siteUrl(), /configuration is required/);
    },
  );
});

test("production invitation route returns 503 before any reservation or delivery when the site URL is absent", async () => {
  await withEnv(
    {
      NODE_ENV: "production",
      VERCEL_ENV: "production",
      VERCEL_URL: undefined,
      NEXT_PUBLIC_SITE_URL: undefined,
      NEXT_PUBLIC_SUPABASE_URL: "https://supabase.example",
      NEXT_PUBLIC_SUPABASE_PUBLISHABLE_KEY: "test-public-key",
      SUPABASE_SERVICE_ROLE_KEY: "test-service-key",
      RESEND_API_KEY: "test-resend-key",
      RESEND_FROM_EMAIL: "invites@example.com",
    },
    async () => {
      const before = globalThis.fetch;
      let requests = 0;
      globalThis.fetch = async () => {
        requests++;
        throw new Error("Unexpected network request");
      };
      try {
        const response = await POST(
          new Request("https://production.example/api/invites/email", {
            method: "POST",
            headers: {
              authorization: "Bearer test-token",
              "content-type": "application/json",
            },
            body: JSON.stringify({
              room: "abcdefgh",
              emails: ["bob@example.com"],
            }),
          }),
        );
        assert.equal(response.status, 503);
        assert.deepEqual(await response.json(), {
          error: "Server email delivery is not configured",
        });
        assert.equal(requests, 0);
      } finally {
        globalThis.fetch = before;
      }
    },
  );
});
