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
  } = {},
) {
  const deleted: string[] = [],
    requests: { html: string; redirect: string }[] = [];
  let redirect = "";
  const admin = {
    auth: {
      getUser: async () => ({ data: { user: { id: "alice" } }, error: null }),
      admin: {
        generateLink: async (args: { options: { redirectTo: string } }) => {
          redirect = args.options.redirectTo;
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
        delete() {
          return {
            eq: async (_key: string, id: string) => {
              deleted.push(id);
              return { error: null };
            },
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
    deleted,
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
  assert.equal(h.deleted.length, 0);
});
test("delivery failures remove reserved invites and redact upstream diagnostics", async () => {
  const h = handler({ fail: true });
  const response = await h.post(
    request({ roomId: "abcdefgh", email: "a@example.com" }),
  );
  assert.equal(response.status, 502);
  assert.deepEqual(h.deleted, ["invite-id"]);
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
  assert.deepEqual(h.deleted, []);
  assert.equal(h.requests.length, 1);
  assert.match(
    (await response.json()).error,
    /unknown.*remains valid.*before retrying/,
  );
});
