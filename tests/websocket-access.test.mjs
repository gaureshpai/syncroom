import assert from "node:assert/strict";
import { test } from "node:test";
import { authorizeUpgrade, serverConfig } from "../sync-server/access.mjs";

const token = "a".repeat(48);
const config = serverConfig({
  SYNCROOM_WS_TOKEN: token,
  SYNCROOM_WS_ORIGINS: "https://app.example",
});
const request = {
  url: "/abcdefgh",
  headers: {
    origin: "https://app.example",
    "sec-websocket-protocol": `syncroom, ${token}`,
  },
};
test("optional server requires explicit credentials, origins and valid ports", () => {
  assert.throws(() => serverConfig({}));
  assert.throws(() => serverConfig({ SYNCROOM_WS_TOKEN: token }));
  assert.throws(() =>
    serverConfig({
      SYNCROOM_WS_TOKEN: token,
      SYNCROOM_WS_ORIGINS: "https://app.example/path",
    }),
  );
  assert.throws(() =>
    serverConfig({
      SYNCROOM_WS_TOKEN: token,
      SYNCROOM_WS_ORIGINS: "https://app.example",
      PORT: "NaN",
    }),
  );
  assert.equal(config.host, "127.0.0.1");
});
test("upgrades reject anonymous, foreign origin and malformed room requests", () => {
  assert.equal(authorizeUpgrade(request, config), 101);
  assert.equal(
    authorizeUpgrade({ ...request, url: "/abcdefgh?token=secret" }, config),
    404,
  );
  assert.equal(
    authorizeUpgrade(
      {
        ...request,
        headers: { ...request.headers, origin: "https://evil.example" },
      },
      config,
    ),
    403,
  );
  assert.equal(
    authorizeUpgrade(
      { ...request, headers: { origin: "https://app.example" } },
      config,
    ),
    401,
  );
  assert.equal(
    authorizeUpgrade(
      {
        ...request,
        headers: {
          ...request.headers,
          "sec-websocket-protocol": "syncroom, wrong",
        },
      },
      config,
    ),
    401,
  );
});

test("browser-incompatible subprotocol secrets fail at startup", () => {
  for (const token of [
    "a".repeat(32) + "=",
    "a".repeat(32) + "/",
    "a".repeat(32) + " ",
    "a".repeat(32) + ",",
  ]) {
    assert.throws(
      () =>
        serverConfig({
          SYNCROOM_WS_TOKEN: token,
          SYNCROOM_WS_ORIGINS: "https://app.example",
        }),
      /base64url/,
    );
  }
  assert.equal(
    serverConfig({
      SYNCROOM_WS_TOKEN: "a".repeat(32) + "-_",
      SYNCROOM_WS_ORIGINS: "https://app.example",
    }).token.length,
    34,
  );
});
