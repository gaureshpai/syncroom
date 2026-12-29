import assert from "node:assert/strict";
import { test } from "node:test";
import { getPathMatch } from "next/dist/shared/lib/router/utils/path-match";
import { canonicalRedirects } from "../next.config.mjs";

const live = {
  VERCEL_ENV: "production",
  SYNCROOM_SITE_MODE: "editor",
  NEXT_PUBLIC_SITE_URL: "https://app.example/",
};

test("other production addresses lead to the same page on the real site", () => {
  const [rule] = canonicalRedirects(live);
  assert.equal(rule.destination, "https://app.example/:path");
  assert.equal(rule.permanent, false);
  const [{ type, value }] = rule.missing;
  assert.equal(type, "host");
  // Next anchors this pattern. The real site must not redirect to itself.
  assert.ok(new RegExp(`^${value}$`).test("app.example"));
  assert.ok(!new RegExp(`^${value}$`).test("app-example"));
  const match = getPathMatch(rule.source, { strict: true });
  for (const path of ["/privacy", "/a/b", "/apiary"])
    assert.ok(match(path), path);
  for (const path of [
    "/",
    "/api",
    "/api/local",
    "/api/auth/callback",
    "/_next/x",
  ])
    assert.equal(match(path), false, path);
});

test("previews, local servers, other modes and bad settings never redirect", () => {
  for (const change of [
    { VERCEL_ENV: "preview" },
    { VERCEL_ENV: undefined },
    { SYNCROOM_SITE_MODE: "legacy" },
    { NEXT_PUBLIC_SITE_URL: undefined },
    { NEXT_PUBLIC_SITE_URL: "not a url" },
    { NEXT_PUBLIC_SITE_URL: "http://127.0.0.1:3000" },
  ])
    assert.deepEqual(canonicalRedirects({ ...live, ...change }), []);
});
