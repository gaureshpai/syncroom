import assert from "node:assert/strict";
import { test } from "node:test";
import { GET, PUT } from "../app/api/rooms/[roomId]/route";

for (const [method, handler] of [
  ["GET", GET],
  ["PUT", PUT],
] as const) {
  test(`${method} legacy API cannot read or overwrite documents`, async () => {
    const originalFetch = globalThis.fetch;
    globalThis.fetch = () => {
      throw new Error("Retired API must not contact a database");
    };
    try {
      const response = await handler();
      assert.equal(response.status, 410);
      assert.equal(response.headers.get("cache-control"), "no-store");
      assert.match((await response.json()).error, /retired/);
    } finally {
      globalThis.fetch = originalFetch;
    }
  });
}
