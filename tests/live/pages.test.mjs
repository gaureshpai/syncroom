import assert from "node:assert/strict";
import { after, before, test } from "node:test";
import { owner, start } from "../../scripts/live-fixture.mjs";

let app;
before(async () => {
  app = await start();
});
after(() => app.stop());
const page = async (path) => {
  const response = await fetch(app.site + path);
  return { response, html: await response.text() };
};

test("pages, APIs and errors all refuse framing, sniffing and leaking links", async () => {
  const replies = [
    (await page("/")).response,
    (await page("/?invite=fixture")).response,
    (await page("/missing")).response,
    (await page("/api/health")).response,
    await app.post(owner, { action: "list" }),
  ];
  for (const { headers, url } of replies) {
    assert.match(
      headers.get("content-security-policy"),
      /frame-ancestors 'none'.*object-src 'none'.*base-uri 'self'.*form-action 'self'/,
      url,
    );
    assert.equal(headers.get("x-frame-options"), "DENY");
    assert.equal(headers.get("x-content-type-options"), "nosniff");
    assert.equal(headers.get("referrer-policy"), "same-origin");
    assert.match(headers.get("permissions-policy"), /camera=\(\)/);
  }
  // The sign-in callback asks for more, and must keep it.
  const callback = await fetch(app.site + "/api/auth/callback", {
    redirect: "manual",
  });
  assert.equal(callback.status, 303);
  assert.equal(callback.headers.get("referrer-policy"), "no-referrer");
});
