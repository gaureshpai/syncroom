import assert from "node:assert/strict";
import { once } from "node:events";
import { mkdtemp, rm } from "node:fs/promises";
import { createRequire } from "node:module";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { test } from "node:test";
import { startSyncServer } from "../sync-server/server.mjs";

const require = createRequire(
  new URL("../sync-server/package.json", import.meta.url),
);
const WebSocket = require("ws");
test("optional server applies access checks to real HTTP/WebSocket requests", {
  timeout: 10000,
}, async () => {
  const path = await mkdtemp(join(tmpdir(), "syncroom-test-"));
  const token = "a".repeat(48);
  const runtime = startSyncServer({
    PORT: "0",
    HOST: "127.0.0.1",
    YPERSISTENCE: path,
    SYNCROOM_WS_TOKEN: token,
    SYNCROOM_WS_ORIGINS: "https://app.example",
  });
  try {
    await once(runtime.server, "listening");
    const port = runtime.server.address().port;
    assert.equal((await fetch(`http://127.0.0.1:${port}/health`)).status, 200);
    assert.equal((await fetch(`http://127.0.0.1:${port}/`)).status, 404);
    async function handshake(protocols, origin) {
      const socket = new WebSocket(
        `ws://127.0.0.1:${port}/abcdefgh`,
        protocols,
        { origin },
      );
      socket.on("error", () => {});
      return new Promise((resolve) => {
        socket.once("unexpected-response", (_request, response) => {
          const status = response.statusCode;
          response.destroy();
          socket.terminate();
          resolve(status);
        });
        socket.once("open", () => {
          socket.once("close", () => resolve(101));
          socket.close();
        });
      });
    }
    assert.equal(
      await handshake(["syncroom", "wrong"], "https://app.example"),
      401,
    );
    assert.equal(
      await handshake(["syncroom", token], "https://evil.example"),
      403,
    );
    assert.equal(
      await handshake(["syncroom", token], "https://app.example"),
      101,
    );
  } finally {
    runtime.close();
    await new Promise((resolve) => setImmediate(resolve));
    await require("@y/websocket-server/utils")
      .getPersistence()
      ?.provider.destroy();
    await rm(path, { recursive: true, force: true });
  }
});
