import http from "node:http";
import { createRequire } from "node:module";
import WebSocket from "ws";

const host = process.env.HOST ?? "0.0.0.0";
const port = Number(process.env.PORT ?? 1234);
const persistencePath = process.env.YPERSISTENCE ?? "./data";
process.env.YPERSISTENCE ??= persistencePath;
const require = createRequire(import.meta.url);
const { setupWSConnection } = require("@y/websocket-server/utils");

const server = http.createServer((_request, response) => {
  response.writeHead(200, { "Content-Type": "application/json" });
  response.end(
    JSON.stringify({
      service: "syncroom-yjs",
      status: "ok",
      persistence: "leveldb",
    }),
  );
});
const websocketServer = new WebSocket.Server({ noServer: true });

websocketServer.on("connection", (connection, request) => {
  setupWSConnection(connection, request);
});

server.on("upgrade", (request, socket, head) => {
  websocketServer.handleUpgrade(request, socket, head, (connection) => {
    websocketServer.emit("connection", connection, request);
  });
});

server.listen(port, host, () => {
  console.log(`syncroom-yjs listening on ${host}:${port}`);
  console.log(`persistent Yjs data: ${persistencePath}`);
});
