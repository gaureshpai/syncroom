import assert from "node:assert/strict";
import test from "node:test";
import { googleOrigin } from "../features/auth/google";

test("Google requires a canonical secure origin outside local development", () => {
  const site = "https://example.org";
  assert.equal(googleOrigin(site + "/", "https://preview.example.org"), site);
  for (const value of [
    undefined,
    "bad",
    "http://example.org",
    "https://foo@example.org",
    site + "/other",
    site + "?next=other",
    site + "#fragment",
    "http://localhost:3100",
  ])
    assert.equal(googleOrigin(value, site), null);
  const local = "http://127.0.0.1:3100";
  assert.equal(googleOrigin(undefined, local), local);
});
