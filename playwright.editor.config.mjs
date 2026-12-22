import { defineConfig } from "playwright/test";
export default defineConfig({
  testDir: "./e2e",
  workers: 1,
  retries: 0,
  forbidOnly: true,
  timeout: 90000,
  expect: { timeout: 15000 },
  reporter: "list",
  outputDir: process.env.SYNCROOM_TEST_URL
    ? "test-results/docker"
    : "test-results/syncroom",
  use: {
    browserName: "chromium",
    headless: true,
    launchOptions: { executablePath: process.env.SYNCROOM_TEST_CHROMIUM },
    actionTimeout: 15000,
    trace: "retain-on-failure",
    screenshot: "only-on-failure",
  },
});
