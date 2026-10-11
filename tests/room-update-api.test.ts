import assert from "node:assert/strict";
import { test } from "node:test";
import type { SupabaseClient } from "@supabase/supabase-js";
import {
  roomAppendReadiness,
  roomUpdateAppender,
} from "../lib/room-update-api";

const update = { p_id: "immutable-id", p_room: "room1234", p_state: "AQI=" };
function client(token: string | null, error: unknown = null) {
  return {
    auth: {
      getSession: async () => ({
        data: { session: token ? { access_token: token } : null },
        error,
      }),
    },
  } as unknown as SupabaseClient;
}

test("browser append requires a session before making a request", async () => {
  for (const auth of [client(null), client("token", new Error("expired"))]) {
    const append = roomUpdateAppender(auth, (async () => {
      throw new Error("must not fetch");
    }) as typeof fetch);
    assert.match(String((await append(update)).error), /signed-in session/);
  }
});

test("browser append preserves retry identity and sends only the validated write DTO", async () => {
  const bodies: string[] = [];
  const append = roomUpdateAppender(client("session-token"), (async (
    url,
    init,
  ) => {
    assert.equal(url, "/api/rooms/room1234/updates");
    assert.equal(init?.method, "POST");
    assert.equal(
      new Headers(init?.headers).get("Authorization"),
      "Bearer session-token",
    );
    assert.equal(init?.redirect, "error");
    bodies.push(String(init?.body));
    return Response.json({ saved: true });
  }) as typeof fetch);
  assert.equal((await append(update)).error, null);
  assert.equal((await append(update)).error, null);
  assert.deepEqual(
    bodies.map((body) => JSON.parse(body)),
    [
      { id: update.p_id, state: update.p_state },
      { id: update.p_id, state: update.p_state },
    ],
  );
});

test("browser append never acknowledges failed, malformed or missing server confirmations", async () => {
  const responses = [
    Response.json({ saved: true }, { status: 403 }),
    Response.json({ code: "23505" }, { status: 409 }),
    Response.json({}),
    new Response("invalid JSON"),
    Response.json({ saved: false }),
  ];
  for (const response of responses) {
    const append = roomUpdateAppender(
      client("token"),
      (async () => response) as typeof fetch,
    );
    assert.ok((await append(update)).error);
  }
  const append = roomUpdateAppender(client("token"), (async () => {
    throw new Error("private upstream details");
  }) as typeof fetch);
  assert.equal(
    String((await append(update)).error),
    "Error: Update persistence is unavailable",
  );
});

test("browser readiness authenticates a no-store read without sending document data", async () => {
  const check = roomAppendReadiness(client("token"), "room1234", (async (
    url,
    init,
  ) => {
    assert.equal(url, "/api/rooms/room1234/updates");
    assert.equal(init?.method, "GET");
    assert.equal(init?.cache, "no-store");
    assert.equal(init?.body, undefined);
    assert.equal(
      new Headers(init?.headers).get("Authorization"),
      "Bearer token",
    );
    return Response.json({ ready: true });
  }) as typeof fetch);
  assert.equal((await check()).error, null);
});

test("browser readiness never treats save acknowledgements or failures as a ready path", async () => {
  for (const response of [
    Response.json({ saved: true }),
    Response.json({ ready: false }),
    Response.json({ ready: true }, { status: 503 }),
    new Response("invalid JSON"),
  ]) {
    const check = roomAppendReadiness(
      client("token"),
      "room1234",
      (async () => response) as typeof fetch,
    );
    assert.ok((await check()).error);
  }
  const check = roomAppendReadiness(client(null), "room1234", (async () => {
    throw new Error("must not fetch");
  }) as typeof fetch);
  assert.match(String((await check()).error), /signed-in session/);
});
