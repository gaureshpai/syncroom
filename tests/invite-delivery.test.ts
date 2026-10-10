import assert from "node:assert/strict";
import { test } from "node:test";
import type { SupabaseClient } from "@supabase/supabase-js";
import { createInviteHandler } from "../features/invites/server";
import { database, identity, owner } from "./database";

function handler(
  options: {
    ambiguous?: boolean;
    fail?: boolean;
    rate?: boolean;
    audit?: boolean;
    link?: boolean;
    cleanup?: boolean;
    cleanupErrors?: number;
    zeroRows?: boolean;
    wrongRow?: boolean;
    unexpired?: boolean;
  } = {},
) {
  const invalidated: { id: string; expires_at: string }[] = [],
    requests: { html: string; redirect: string }[] = [];
  let redirect = "";
  const admin = {
    auth: {
      getUser: async () => ({ data: { user: { id: "alice" } }, error: null }),
      admin: {
        generateLink: async (args: { options: { redirectTo: string } }) => {
          redirect = args.options.redirectTo;
          if (options.link)
            return { data: {}, error: { message: "secret link error" } };
          return {
            data: {
              properties: { action_link: 'https://auth.example/?a=1&b="x"' },
            },
            error: null,
          };
        },
      },
    },
    from() {
      return {
        update(values: { expires_at: string }) {
          return {
            eq: (_key: string, id: string) => ({
              select: () => ({
                maybeSingle: async () => {
                  invalidated.push({ id, ...values });
                  if (options.cleanup) throw new Error("secret cleanup error");
                  if (invalidated.length <= (options.cleanupErrors ?? 0))
                    return {
                      data: null,
                      error: { message: "secret cleanup error" },
                    };
                  return {
                    data: options.zeroRows
                      ? null
                      : {
                          id: options.wrongRow ? "other-id" : id,
                          expires_at: options.unexpired
                            ? "2099-01-01T00:00:00.000Z"
                            : values.expires_at,
                        },
                    error: null,
                  };
                },
              }),
            }),
          };
        },
        insert: async () => ({
          error: options.audit ? { message: "audit failed" } : null,
        }),
      };
    },
  } as unknown as SupabaseClient;
  const caller = {
    rpc: async () =>
      options.rate
        ? { error: { code: "P4290" }, data: null }
        : { data: { id: "invite-id", token: "secret" }, error: null },
  } as unknown as SupabaseClient;
  return {
    invalidated,
    requests,
    post: createInviteHandler({
      admin,
      caller: () => caller,
      redirectUrl: "https://preview.example",
      resendKey: "resend-secret",
      from: "invites@example.com",
      fetch: (async (_url: unknown, init: RequestInit) => {
        const body = JSON.parse(init.body as string);
        requests.push({ html: body.html, redirect });
        if (options.ambiguous)
          throw new Error("response lost after acceptance");
        return new Response(
          options.fail ? "sensitive upstream diagnostics" : "{}",
          { status: options.fail ? 500 : 200 },
        );
      }) as typeof fetch,
    }),
  };
}
const request = (body: unknown, authorization = "Bearer token") =>
  new Request("https://preview.example/api/invites/email", {
    method: "POST",
    headers: { authorization },
    body: JSON.stringify(body),
  });

test("invite endpoint validates untrusted JSON and bounded bodies", async () => {
  const h = handler();
  for (const body of [
    null,
    [],
    { roomId: 123, email: [] },
    { roomId: "abcdefgh", email: "bad@" },
    { roomId: "bad", email: "a@example.com" },
  ])
    assert.equal((await h.post(request(body))).status, 400);
  assert.equal(
    (await h.post(request({ value: "x".repeat(5000) }))).status,
    413,
  );
  assert.equal((await h.post(request({}, "token"))).status, 401);
  assert.equal(h.requests.length, 0);
});
test("delivery uses preview URLs, escapes HTML and preserves sent status after audit failure", async () => {
  const h = handler({ audit: true });
  const response = await h.post(
    request({ roomId: " ABCDEFGH ", email: "ALICE@EXAMPLE.COM" }),
  );
  assert.equal(response.status, 200);
  assert.equal((await response.json()).auditRecorded, false);
  assert.equal(
    h.requests[0].redirect,
    "https://preview.example/?inviteToken=secret",
  );
  assert.match(h.requests[0].html, /&amp;b=&quot;x&quot;/);
  assert.equal(h.invalidated.length, 0);
});
test("delivery failures expire reserved invites and redact upstream diagnostics", async () => {
  const h = handler({ fail: true });
  const response = await h.post(
    request({ roomId: "abcdefgh", email: "a@example.com" }),
  );
  assert.equal(response.status, 502);
  assert.deepEqual(h.invalidated, [
    { id: "invite-id", expires_at: "1970-01-01T00:00:00.000Z" },
  ]);
  assert.doesNotMatch(
    JSON.stringify(await response.json()),
    /sensitive|resend-secret/,
  );
  const rate = handler({ rate: true });
  assert.equal(
    (await rate.post(request({ roomId: "abcdefgh", email: "a@example.com" })))
      .status,
    429,
  );
});
test("database serializes per-user invitation limits", async () => {
  const db = await database();
  try {
    await identity(db, owner);
    await db.query(
      "select public.create_room('abcdefgh', 'Notes', 'password123')",
    );
    for (let i = 0; i < 20; i++)
      await db.query("select public.create_room_invite('abcdefgh', $1)", [
        `person${i}@example.com`,
      ]);
    await assert.rejects(
      db.query(
        "select public.create_room_invite('abcdefgh', 'next@example.com')",
      ),
      /Too many invitations/,
    );
  } finally {
    await db.close();
  }
});

test("ambiguous email delivery retains the invite and discourages duplicate retries", async () => {
  const h = handler({ ambiguous: true });
  const response = await h.post(
    request({ roomId: "abcdefgh", email: "a@example.com" }),
  );
  assert.equal(response.status, 502);
  assert.deepEqual(h.invalidated, []);
  assert.equal(h.requests.length, 1);
  assert.match(
    (await response.json()).error,
    /unknown.*remains valid.*before retrying/,
  );
});

test("link-generation failures expire attempts and cleanup errors stay controlled", async () => {
  for (const cleanup of [false, true]) {
    const h = handler({ link: true, cleanup });
    const response = await h.post(
      request({ roomId: "abcdefgh", email: "a@example.com" }),
    );
    assert.equal(response.status, 502);
    assert.equal(h.requests.length, 0);
    assert.equal(h.invalidated.length, cleanup ? 2 : 1);
    if (cleanup)
      assert.match(
        (await response.clone().json()).error,
        /expiry could not be confirmed.*may remain valid/,
      );
    assert.doesNotMatch(JSON.stringify(await response.json()), /secret/);
  }
});

test("failed delivery attempts remain rate limited and their tokens cannot join", async () => {
  const db = await database();
  const tokens: string[] = [];
  try {
    await identity(db, owner);
    await db.query(
      "select public.create_room('abcdefgh', 'Notes', 'password123')",
    );
    const admin = {
      auth: {
        getUser: async () => ({ data: { user: { id: owner } }, error: null }),
        admin: {
          generateLink: async () => ({
            data: { properties: { action_link: "https://auth.example/" } },
            error: null,
          }),
        },
      },
      from: () => ({
        update: (values: { expires_at: string }) => ({
          eq: (_key: string, id: string) => ({
            select: () => ({
              maybeSingle: async () => {
                const { rows } = await db.query<{
                  id: string;
                  expires_at: Date;
                }>(
                  "update public.room_invites set expires_at = $1 where id = $2 returning id, expires_at",
                  [values.expires_at, id],
                );
                return { data: rows[0] ?? null, error: null };
              },
            }),
          }),
        }),
      }),
    } as unknown as SupabaseClient;
    const caller = {
      rpc: async () => {
        try {
          const { rows } = await db.query<{
            invite: { id: string; token: string };
          }>(
            "select public.create_room_invite('abcdefgh', 'member@example.com') as invite",
          );
          tokens.push(rows[0].invite.token);
          return { data: rows[0].invite, error: null };
        } catch (error) {
          return { data: null, error };
        }
      },
    } as unknown as SupabaseClient;
    const post = createInviteHandler({
      admin,
      caller: () => caller,
      redirectUrl: "https://preview.example",
      resendKey: "key",
      from: "invites@example.com",
      fetch: (async () =>
        new Response("rejected", { status: 400 })) as typeof fetch,
    });
    for (let i = 0; i < 20; i++)
      assert.equal(
        (
          await post(
            request({ roomId: "abcdefgh", email: "member@example.com" }),
          )
        ).status,
        502,
      );
    assert.equal(
      (await post(request({ roomId: "abcdefgh", email: "member@example.com" })))
        .status,
      429,
    );
    // Move each exhausted minute window into the same hour. Failed attempts
    // must also exhaust the hourly ceiling rather than disappearing on cleanup.
    for (let batch = 0; batch < 4; batch++) {
      await db.query(
        "update public.room_invites set created_at = now() - interval '2 minutes'",
      );
      for (let i = 0; i < 20; i++)
        assert.equal(
          (
            await post(
              request({ roomId: "abcdefgh", email: "member@example.com" }),
            )
          ).status,
          502,
        );
    }
    await db.query(
      "update public.room_invites set created_at = now() - interval '2 minutes'",
    );
    assert.equal(
      (await post(request({ roomId: "abcdefgh", email: "member@example.com" })))
        .status,
      429,
    );
    const { rows } = await db.query<{ count: number }>(
      "select count(*)::int as count from public.room_invites where expires_at < now()",
    );
    assert.equal(rows[0].count, 100);
    await identity(db, "22222222-2222-4222-8222-222222222222");
    for (const token of tokens)
      await assert.rejects(
        db.query("select public.accept_room_invite($1)", [token]),
        /expired|invalid/i,
      );
  } finally {
    await db.close();
  }
});

test("returned expiry errors retry once and persistent errors report unconfirmed validity", async () => {
  for (const cleanupErrors of [1, 2]) {
    const h = handler({ fail: true, cleanupErrors });
    const response = await h.post(
      request({ roomId: "abcdefgh", email: "a@example.com" }),
    );
    assert.equal(response.status, 502);
    assert.equal(h.invalidated.length, 2);
    const body = await response.json();
    if (cleanupErrors === 1) assert.match(body.error, /Email delivery failed/);
    else
      assert.match(
        body.error,
        /expiry could not be confirmed.*may remain valid/,
      );
    assert.doesNotMatch(JSON.stringify(body), /secret|diagnostics/);
  }
});

test("expiry requires a returned matching expired row, not merely error:null", async () => {
  for (const options of [
    { zeroRows: true },
    { wrongRow: true },
    { unexpired: true },
  ]) {
    const h = handler({ fail: true, ...options });
    const response = await h.post(
      request({ roomId: "abcdefgh", email: "a@example.com" }),
    );
    assert.equal(response.status, 502);
    assert.equal(h.invalidated.length, 2);
    assert.match(
      (await response.json()).error,
      /expiry could not be confirmed.*may remain valid/,
    );
  }
});
