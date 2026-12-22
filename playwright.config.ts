import { defineConfig } from "@playwright/test";

export default defineConfig({
  testDir: "./tests/e2e",
  timeout: 30000,
  retries: process.env.CI ? 1 : 0,
  workers: 1,
  reporter: [["list"], ["html", { open: "never" }]],
  use: {
    launchOptions: { executablePath: process.env.SYNCROOM_TEST_CHROMIUM },
    baseURL: "http://127.0.0.1:3100",
    trace: "retain-on-failure",
    screenshot: "only-on-failure",
  },
  webServer: {
    command: "pnpm build && pnpm start --hostname 127.0.0.1 --port 3100",
    url: "http://127.0.0.1:3100",
    timeout: 120000,
    reuseExistingServer: false,
    env: {
      SYNCROOM_SITE_MODE: "legacy",
      SYNCROOM_CUTOVER: "",
      NEXT_PUBLIC_SUPABASE_URL: "http://127.0.0.1:54321",
      NEXT_PUBLIC_SUPABASE_PUBLISHABLE_KEY: "test-public-key",
      NEXT_PUBLIC_SUPABASE_ANON_KEY: "",
      NEXT_PUBLIC_SITE_URL: "http://127.0.0.1:3100",
      SUPABASE_SERVICE_ROLE_KEY: "",
      RESEND_API_KEY: "",
      RESEND_FROM_EMAIL: "",
      NEXT_TELEMETRY_DISABLED: "1",
    },
  },
});
