import assert from "node:assert/strict";
import test from "node:test";
import * as Y from "yjs";
import {
  createRoomUpdateHandler,
  createRoomUpdateReadinessHandler,
} from "../lib/room-update-handler";

const id = "11111111-1111-4111-8111-111111111111";
const userId = "22222222-2222-4222-8222-222222222222";
function encode(bytes: Uint8Array) {
  return Buffer.from(bytes).toString("base64");
}
function validState() {
  const doc = new Y.Doc();
  doc.getText("text").insert(0, "hello");
  const result = encode(Y.encodeStateAsUpdate(doc));
  doc.destroy();
  return result;
}
function request(body: unknown, token = "user-access-token") {
  return new Request("https://syncroom.test/api/rooms/abcdefgh/updates", {
    method: "POST",
    headers: { Authorization: `Bearer ${token}` },
    body: JSON.stringify(body),
  });
}
function setup(status = 200) {
  const calls: { url: string; init?: RequestInit }[] = [];
  const fetcher: typeof fetch = async (input, init) => {
    calls.push({ url: String(input), init });
    if (String(input).includes("/auth/")) return Response.json({ id: userId });
    return Response.json(
      status === 200 ? true : { message: "secret database internals" },
      { status },
    );
  };
  return {
    calls,
    handler: createRoomUpdateHandler({
      url: "https://project.supabase.co",
      serviceKey: "server-only-key",
      fetch: fetcher,
    }),
  };
}
test("trusted append verifies bearer identity and preserves immutable retry payload", async () => {
  const { calls, handler } = setup();
  const body = { id, state: validState() };
  for (let attempt = 0; attempt < 2; attempt++)
    assert.equal((await handler(request(body), "abcdefgh")).status, 200);
  assert.equal(calls.length, 4);
  assert.equal(
    new Headers(calls[0].init?.headers).get("Authorization"),
    "Bearer user-access-token",
  );
  assert.equal(
    new Headers(calls[1].init?.headers).get("Authorization"),
    "Bearer server-only-key",
  );
  assert.equal(calls[1].init?.redirect, "error");
  assert.ok(calls[1].init?.signal);
  assert.deepEqual(JSON.parse(String(calls[1].init?.body)), {
    p_id: id,
    p_room: "abcdefgh",
    p_state: body.state,
    p_user_id: userId,
  });
  assert.equal(calls[1].init?.body, calls[3].init?.body);
});
test("invalid room, forged identity, malformed JSON/base64/Yjs and trailing bytes never reach append", async () => {
  const { calls, handler } = setup();
  for (const body of [
    { id, state: validState(), userId },
    { id: "invalid", state: validState() },
    { id, state: "***" },
    { id, state: "AQ==" },
    { id, state: `${validState()}\n` },
    {
      id,
      state: encode(
        Uint8Array.from([...Buffer.from(validState(), "base64"), 0]),
      ),
    },
    { id, state: "AAA=" },
  ]) {
    assert.equal((await handler(request(body), "abcdefgh")).status, 400);
  }
  assert.equal(
    (await handler(request({ id, state: validState() }), "../room")).status,
    400,
  );
  assert.equal(
    (
      await handler(
        new Request("https://test", {
          method: "POST",
          headers: { Authorization: "Bearer token" },
          body: "{",
        }),
        "abcdefgh",
      )
    ).status,
    400,
  );
  assert.ok(calls.every((call) => call.url.endsWith("/auth/v1/user")));
});
test("streamed oversized request is cancelled before any append request", async () => {
  const { calls, handler } = setup();
  let cancelled = false;
  const stream = new ReadableStream<Uint8Array>({
    start(controller) {
      controller.enqueue(new Uint8Array(2 * 1024 * 1024 + 1025));
    },
    cancel() {
      cancelled = true;
    },
  });
  const req = new Request("https://test", {
    method: "POST",
    headers: { Authorization: "Bearer token" },
    body: stream,
    duplex: "half",
  } as RequestInit);
  assert.equal((await handler(req, "abcdefgh")).status, 413);
  assert.equal(cancelled, true);
  assert.equal(calls.length, 1);
  assert.ok(calls[0].url.endsWith("/auth/v1/user"));
});
test("missing configuration and expired sessions cannot write", async () => {
  let calls = 0;
  const fetcher: typeof fetch = async () => {
    calls++;
    return Response.json({ message: "private" }, { status: 401 });
  };
  assert.equal(
    (await createRoomUpdateHandler({ fetch: fetcher })(request({}), "abcdefgh"))
      .status,
    503,
  );
  const handler = createRoomUpdateHandler({
    url: "https://project.supabase.co",
    serviceKey: "server-only",
    fetch: fetcher,
  });
  assert.equal(
    (await handler(request({ id, state: validState() }), "abcdefgh")).status,
    401,
  );
  assert.equal(calls, 1);
  const malformed = new Request("https://test", {
    method: "POST",
    headers: { Authorization: "Bearer fake" },
    body: "{",
  });
  assert.equal((await handler(malformed, "abcdefgh")).status, 401);
  assert.equal(malformed.bodyUsed, false);
  assert.equal(calls, 2);
});
test("membership failures and upstream exceptions redact internal messages", async () => {
  for (const status of [403, 409, 500]) {
    const { handler } = setup(status);
    const response = await handler(
      request({ id, state: validState() }),
      "abcdefgh",
    );
    assert.equal(response.status, status === 500 ? 502 : status);
    assert.equal((await response.text()).includes("secret"), false);
  }
  const handler = createRoomUpdateHandler({
    url: "https://project.supabase.co",
    serviceKey: "server-only",
    fetch: async () => {
      throw new Error("secret token");
    },
  });
  const response = await handler(
    request({ id, state: validState() }),
    "abcdefgh",
  );
  assert.equal(response.status, 502);
  assert.equal((await response.text()).includes("secret"), false);
});
test("valid unresolved suffixes and deletion-before-insertion remain persistable", async () => {
  const doc = new Y.Doc();
  doc.getText("text").insert(0, "prefix");
  const vector = Y.encodeStateVector(doc);
  doc.getText("text").insert(6, "suffix");
  const suffix = Y.encodeStateAsUpdate(doc, vector);
  const afterInsert = Y.encodeStateVector(doc);
  doc.getText("text").delete(0, 2);
  const deletion = Y.encodeStateAsUpdate(doc, afterInsert);
  const { calls, handler } = setup();
  for (const update of [suffix, deletion])
    assert.equal(
      (await handler(request({ id, state: encode(update) }), "abcdefgh"))
        .status,
      200,
    );
  assert.equal(calls.length, 4);
  doc.destroy();
});

test("missing bearer and invalid verified identity never call the append RPC", async () => {
  const calls: string[] = [];
  const handler = createRoomUpdateHandler({
    url: "https://project.supabase.co",
    serviceKey: "server-only",
    fetch: async (input) => {
      calls.push(String(input));
      return Response.json({ id: "forged" });
    },
  });
  assert.equal(
    (
      await handler(
        new Request("https://test", {
          method: "POST",
          body: JSON.stringify({ id, state: validState() }),
        }),
        "abcdefgh",
      )
    ).status,
    401,
  );
  assert.equal(calls.length, 0);
  assert.equal(
    (await handler(request({ id, state: validState() }), "abcdefgh")).status,
    401,
  );
  assert.equal(calls.length, 1);
  assert.ok(calls[0].endsWith("/auth/v1/user"));
});

test("valid GC structs and skipped clock ranges pass the trusted V1 validator", async () => {
  const doc = new Y.Doc();
  const text = doc.getText("text");
  text.insert(0, "a");
  const initial = Y.encodeStateAsUpdate(doc);
  text.insert(1, "b");
  const middleVector = Y.encodeStateVector(doc);
  text.insert(2, "c");
  const suffix = Y.encodeStateAsUpdate(doc, middleVector);
  const skipped = Y.mergeUpdates([initial, suffix]);
  assert.ok(
    Y.decodeUpdate(skipped).structs.some((struct) => struct instanceof Y.Skip),
  );
  text.delete(0, 3);
  const nested = new Y.Map<string>();
  doc.getMap("root").set("nested", nested);
  nested.set("child", "value");
  doc.getMap("root").delete("nested");
  const deleted = Y.encodeStateAsUpdate(doc);
  assert.ok(
    Y.decodeUpdate(deleted).structs.some((struct) => struct instanceof Y.GC),
  );
  const { handler } = setup();
  for (const state of [skipped, deleted])
    assert.equal(
      (await handler(request({ id, state: encode(state) }), "abcdefgh")).status,
      200,
    );
  doc.destroy();
});

test("readiness verifies identity and calls only the read-only contract RPC", async () => {
  const calls: { url: string; init?: RequestInit }[] = [];
  const handler = createRoomUpdateReadinessHandler({
    url: "https://project.supabase.co",
    serviceKey: "server-only-key",
    fetch: async (input, init) => {
      calls.push({ url: String(input), init });
      return Response.json(
        String(input).includes("/auth/") ? { id: userId } : true,
      );
    },
  });
  const response = await handler(
    new Request("https://test", {
      headers: { Authorization: "Bearer user-access-token" },
    }),
    "abcdefgh",
  );
  assert.equal(response.status, 200);
  assert.deepEqual(await response.json(), { ready: true });
  assert.equal(response.headers.get("Cache-Control"), "no-store");
  assert.equal(calls.length, 2);
  assert.ok(calls[1].url.endsWith("/rpc/check_room_append"));
  assert.deepEqual(JSON.parse(String(calls[1].init?.body)), {
    p_room: "abcdefgh",
    p_user_id: userId,
  });
  assert.equal(
    new Headers(calls[1].init?.headers).get("Authorization"),
    "Bearer server-only-key",
  );
  assert.equal(calls[1].init?.redirect, "error");
  assert.ok(calls[1].init?.signal);
});
test("readiness rejects missing server configuration and invalid sessions before checking storage", async () => {
  let calls = 0;
  const fetcher: typeof fetch = async () => {
    calls++;
    return Response.json({ message: "private" }, { status: 401 });
  };
  assert.equal(
    (
      await createRoomUpdateReadinessHandler({ fetch: fetcher })(
        request({}),
        "abcdefgh",
      )
    ).status,
    503,
  );
  const handler = createRoomUpdateReadinessHandler({
    url: "https://project.supabase.co",
    serviceKey: "server-only",
    fetch: fetcher,
  });
  assert.equal((await handler(request({}), "../room")).status, 400);
  assert.equal(calls, 0);
  assert.equal((await handler(request({}), "abcdefgh")).status, 401);
  assert.equal(calls, 1);
});
test("readiness never unlocks editing for outsiders, missing RPC, false or malformed results", async () => {
  for (const [status, result, expected] of [
    [403, { message: "secret" }, 403],
    [404, { message: "secret" }, 503],
    [500, { message: "secret" }, 503],
    [200, false, 503],
    [200, null, 503],
    [200, { ready: true }, 503],
    [200, "true", 503],
  ] as const) {
    const calls: string[] = [];
    const handler = createRoomUpdateReadinessHandler({
      url: "https://project.supabase.co",
      serviceKey: "server-only",
      fetch: async (input) => {
        calls.push(String(input));
        return String(input).includes("/auth/")
          ? Response.json({ id: userId })
          : Response.json(result, { status });
      },
    });
    const response = await handler(request({}), "abcdefgh");
    assert.equal(response.status, expected);
    assert.equal((await response.text()).includes("secret"), false);
    assert.ok(
      calls.every(
        (url) =>
          url.endsWith("/auth/v1/user") ||
          url.endsWith("/rpc/check_room_append"),
      ),
    );
  }
});
test("readiness malformed JSON and transport failures fail closed without leaking details", async () => {
  for (const mode of ["json", "transport"]) {
    const handler = createRoomUpdateReadinessHandler({
      url: "https://project.supabase.co",
      serviceKey: "server-only",
      fetch: async (input) => {
        if (String(input).includes("/auth/"))
          return Response.json({ id: userId });
        if (mode === "json") return new Response("secret malformed response");
        throw new Error("secret service token");
      },
    });
    const response = await handler(request({}), "abcdefgh");
    assert.equal(response.status, 503);
    assert.equal((await response.text()).includes("secret"), false);
  }
});
