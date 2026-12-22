import { expect, test } from "@playwright/test";

test("legacy mode rejects editor data and callback endpoints before authentication", async ({
  request,
}) => {
  for (const [method, path] of [
    ["POST", "/api/local"],
    ["POST", "/api/files"],
    ["GET", "/api/files"],
    ["GET", "/api/auth/callback?code=unused"],
  ]) {
    const response = await request.fetch(path, { method, maxRedirects: 0 });
    expect(response.status(), path).toBe(503);
    expect(response.headers()["cache-control"]).toContain("no-store");
    expect(response.headers()["set-cookie"]).toBeUndefined();
  }
});
