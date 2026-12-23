import assert from "node:assert/strict";
import { test } from "node:test";
import { siteMode } from "../lib/site-mode";

const local = {
  SYNCROOM_SITE_MODE: "editor",
  SYNCROOM_BACKEND: "sqlite",
  SYNCROOM_DB: "./fixture.sqlite",
};

const hosted = {
  SYNCROOM_SITE_MODE: "editor",
  SYNCROOM_BACKEND: "supabase",
  SYNCROOM_CUTOVER: "confirmed",
  SUPABASE_PUBLISHABLE_KEY: "fixture",
  SYNCROOM_SUPABASE_SECRET_KEY: "fixture",
  NEXT_PUBLIC_SUPABASE_URL: "https://PROJECT.example:443/",
  SUPABASE_URL: "https://project.example",
  NEXT_PUBLIC_SITE_URL: "https://app.example",
  SYNCROOM_SITE_URL: "https://app.example/",
};

test("existing deployments stay on legacy until explicitly switched", () => {
  assert.equal(siteMode({}), "legacy");
  for (const mode of [undefined, "legacy"]) {
    assert.equal(siteMode({ ...hosted, SYNCROOM_SITE_MODE: mode }), "blocked");
    assert.equal(siteMode({ SYNCROOM_SITE_MODE: mode }), "legacy");
  }
  assert.equal(siteMode({ ...hosted, SYNCROOM_SITE_MODE: "edit" }), "blocked");
  assert.equal(siteMode({ SYNCROOM_SITE_MODE: "editor" }), "blocked");
  assert.equal(siteMode({ ...local, SYNCROOM_BACKEND: "other" }), "blocked");
});

test("SQLite requires an explicit file and cannot run on Vercel", () => {
  assert.equal(siteMode(local), "editor");
  for (const db of [undefined, "", "   "]) {
    assert.equal(siteMode({ ...local, SYNCROOM_DB: db }), "blocked");
  }
  for (const key of [
    "VERCEL",
    "VERCEL_ENV",
    "VERCEL_TARGET_ENV",
    "VERCEL_REGION",
    "VERCEL_URL",
  ]) {
    assert.equal(siteMode({ ...local, [key]: "1" }), "blocked", key);
  }
});

test("hosted cutover requires confirmation and matching origin pairs", () => {
  assert.equal(siteMode(hosted), "editor");
  assert.equal(
    siteMode({ ...hosted, SUPABASE_PUBLISHABLE_KEY: "" }),
    "blocked",
  );
  assert.equal(
    siteMode({ ...hosted, SYNCROOM_SUPABASE_SECRET_KEY: "" }),
    "blocked",
  );
  assert.equal(
    siteMode({ ...local, SYNCROOM_CUTOVER: "confirmed" }),
    "blocked",
  );
  assert.equal(siteMode({ ...hosted, SYNCROOM_CUTOVER: "yes" }), "blocked");
  for (const key of [
    "SYNCROOM_CUTOVER",
    "SUPABASE_URL",
    "NEXT_PUBLIC_SUPABASE_URL",
    "SYNCROOM_SITE_URL",
    "NEXT_PUBLIC_SITE_URL",
  ]) {
    assert.equal(siteMode({ ...hosted, [key]: undefined }), "blocked", key);
    assert.equal(
      siteMode({ ...hosted, [key]: "https://other.example" }),
      "blocked",
      key,
    );
  }
});

test("even matching pairs must be trustworthy origins", () => {
  for (const origin of [
    "invalid",
    "http://app.example",
    "https://app.example/path",
    "https://app.example?query=1",
    "https://app.example#fragment",
    "https://user@app.example",
    "http://127.0.0.1.example",
  ]) {
    assert.equal(
      siteMode({
        ...hosted,
        NEXT_PUBLIC_SITE_URL: origin,
        SYNCROOM_SITE_URL: origin,
      }),
      "blocked",
      origin,
    );
    assert.equal(
      siteMode({
        ...hosted,
        NEXT_PUBLIC_SUPABASE_URL: origin,
        SUPABASE_URL: origin,
      }),
      "blocked",
      origin,
    );
  }
  assert.equal(
    siteMode({
      ...hosted,
      NEXT_PUBLIC_SUPABASE_URL: "http://127.0.0.1:54321",
      SUPABASE_URL: "http://127.0.0.1:54321/",
      NEXT_PUBLIC_SITE_URL: "http://localhost:3300",
      SYNCROOM_SITE_URL: "http://localhost:3300/",
    }),
    "editor",
  );
});
