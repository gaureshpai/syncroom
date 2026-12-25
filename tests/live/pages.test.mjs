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

test("the public site shows its notices only once the operator has completed them", async () => {
  const facts = {
    SYNCROOM_OPERATOR_NAME: "Example <Operator>",
    SYNCROOM_OPERATOR_CONTACT: "privacy@example.org",
    SYNCROOM_OPERATOR_HOSTING: "Example hosting",
    SYNCROOM_OPERATOR_RETENTION: "Example retention",
    SYNCROOM_OPERATOR_DELETION: "Example deletion",
  };
  const [bare, complete] = await Promise.all(
    [{}, facts].map((env) => start({ env: { VERCEL: "1", ...env } })),
  );
  try {
    for (const path of ["/privacy", "/terms", "/about"]) {
      // The loading screen has already streamed, so Next answers 200 here.
      const hidden = await (await fetch(bare.site + path)).text();
      assert.match(hidden, /noindex/, path);
      assert.doesNotMatch(
        hidden,
        /Privacy in|Using Syncroom|Write together/,
        path,
      );
      const response = await fetch(complete.site + path);
      assert.equal(response.status, 200, path);
      const html = await response.text();
      assert.doesNotMatch(html, /draft|candidate|must confirm/i, path);
      if (path === "/about") continue;
      assert.match(html, /Example &lt;Operator&gt;/);
      assert.match(html, /href="mailto:privacy@example.org"/);
    }
    const privacy = await (await fetch(complete.site + "/privacy")).text();
    for (const fact of ["hosting", "retention", "deletion"])
      assert.ok(privacy.includes("Example " + fact), fact);
  } finally {
    await Promise.all([bare.stop(), complete.stop()]);
  }
  // Other hosts still show the draft, marked as one.
  const { response, html } = await page("/privacy");
  assert.equal(response.status, 200);
  assert.match(html, /must confirm contact/);
});

test("search results, shared links and missing pages describe the site", async () => {
  const { html } = await page("/");
  assert.match(html, /name="description" content="Write documents together/);
  assert.doesNotMatch(html, /learning room|WebSockets/);
  assert.match(html, /name="twitter:card" content="summary_large_image"/);
  const image = html.match(/property="og:image" content="([^"]+)"/)?.[1];
  assert.ok(image);
  const { pathname, search } = new URL(image);
  const response = await fetch(app.site + pathname + search);
  assert.equal(response.headers.get("content-type"), "image/png");
  assert.ok((await response.arrayBuffer()).byteLength > 5000);
  const missing = await page("/no-such-page");
  assert.equal(missing.response.status, 404);
  assert.match(missing.html, /Page not found/);
  assert.doesNotMatch(missing.html, /room does not exist/i);
});
