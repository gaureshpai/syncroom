import assert from "node:assert/strict";
import { test } from "node:test";
import type { SupabaseClient } from "@supabase/supabase-js";
import { consumeAuthCallback } from "../features/auth/session";
import { siteUrl } from "../lib/site-url";

test("StrictMode callback duplication performs one exchange and preserves invitations", async () => {
  let calls = 0;
  const replaced: string[] = [];
  const client = {
    auth: {
      async exchangeCodeForSession() {
        calls++;
        await Promise.resolve();
        return { error: null };
      },
    },
  } as unknown as SupabaseClient;
  await Promise.all(
    [1, 2].map(() =>
      consumeAuthCallback(
        client,
        "https://preview.example/?code=secret&inviteToken=invite",
        (v) => replaced.push(v),
      ),
    ),
  );
  assert.equal(calls, 1);
  assert.deepEqual(replaced, ["/?inviteToken=invite", "/?inviteToken=invite"]);
});
test("implicit magic links establish a session and scrub fragment credentials", async () => {
  let tokens: unknown;
  let path = "";
  const client = {
    auth: {
      async setSession(value: unknown) {
        tokens = value;
        return { error: null };
      },
    },
  } as unknown as SupabaseClient;
  await consumeAuthCallback(
    client,
    "https://preview.example/?inviteToken=invite#access_token=access&refresh_token=refresh",
    (v) => {
      path = v;
    },
  );
  assert.deepEqual(tokens, {
    access_token: "access",
    refresh_token: "refresh",
  });
  assert.equal(path, "/?inviteToken=invite");
});
test("callback failure is surfaced while secret values are removed", async () => {
  let path = "";
  const client = {
    auth: {
      async exchangeCodeForSession() {
        return { error: { message: "Expired link" } };
      },
    },
  } as unknown as SupabaseClient;
  await assert.rejects(
    consumeAuthCallback(client, "https://example.com/?code=secret", (v) => {
      path = v;
    }),
    /Expired link/,
  );
  assert.equal(path, "/");
});
test("browser redirects stay on the current preview origin and reject unsafe URLs", () => {
  assert.equal(
    siteUrl("https://preview.example/path"),
    "https://preview.example",
  );
  assert.throws(() => siteUrl("javascript:alert(1)"));
  assert.throws(() => siteUrl("https://user:password@example.com"));
});

test("one-time invitations are accepted once across duplicate effects", async () => {
  const { acceptInvitation } = await import("../features/rooms/invitation");
  let accepted = 0;
  const room = { id: "abcdefgh", title: "Notes", role: "member" };
  const client = {
    rpc: async (name: string) => {
      if (name === "accept_room_invite") {
        accepted++;
        return { data: room, error: null };
      }
      return { data: { ...room, members: [], changelog: [] }, error: null };
    },
  } as unknown as SupabaseClient;
  const [first, second] = await Promise.all(
    [1, 2].map(() => acceptInvitation(client, "alice", "token")),
  );
  assert.equal(accepted, 1);
  assert.deepEqual(first, second);
});

test("recovery query markers are consumed without losing invitation parameters", async () => {
  const client = {
    auth: { exchangeCodeForSession: async () => ({ error: null }) },
  } as unknown as SupabaseClient;
  for (const query of [
    "type=recovery&code=secret&inviteToken=invite",
    "type=recovery&inviteToken=invite",
  ]) {
    let path = "";
    await consumeAuthCallback(
      client,
      `https://preview.example/?${query}`,
      (v) => {
        path = v;
      },
    );
    assert.equal(path, "/?inviteToken=invite");
  }
});

test("only a successfully consumed recovery callback enables recovery", async () => {
  const client = {
    auth: {
      exchangeCodeForSession: async () => ({ error: null }),
      setSession: async () => ({ error: null }),
    },
  } as unknown as SupabaseClient;
  for (const [suffix, expected] of [
    ["?type=recovery", false],
    ["?type=recovery&code=valid", true],
    ["?code=valid", false],
    ["#type=recovery&access_token=access&refresh_token=refresh", true],
  ] as const) {
    assert.equal(
      await consumeAuthCallback(
        client,
        `https://example.com/${suffix}`,
        () => {},
      ),
      expected,
    );
  }
});
