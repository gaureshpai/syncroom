import http from "node:http";
import { createRequire } from "node:module";
import { pathToFileURL } from "node:url";
import WebSocket from "ws";
import { authorizeUpgrade, serverConfig } from "./access.mjs";

export function startSyncServer(env = process.env) {
  const config = serverConfig(env);
  process.env.YPERSISTENCE ??= env.YPERSISTENCE ?? "./data";
  const require = createRequire(import.meta.url);
  const { setupWSConnection } = require("@y/websocket-server/utils");
  const server = http.createServer((request, response) => {
    const healthy = request.method === "GET" && request.url === "/health";
    response.writeHead(healthy ? 200 : 404, {
      "Content-Type": "application/json",
      "Cache-Control": "no-store",
    });
    response.end(
      JSON.stringify(
        healthy
          ? { service: "syncroom-yjs", status: "ok" }
          : { error: "Not found" },
      ),
    );
  });
  const websocketServer = new WebSocket.Server({
    noServer: true,
    maxPayload: 1024 * 1024,
    perMessageDeflate: false,
    handleProtocols: () => "syncroom",
  });
  websocketServer.on("connection", (connection, request) => {
    setupWSConnection(connection, request);
  });
  server.on("upgrade", (request, socket, head) => {
    const status = authorizeUpgrade(request, config);
    if (status !== 101) {
      socket.end(`HTTP/1.1 ${status} Rejected\r\nConnection: close\r\n\r\n`);
      return;
    }
    websocketServer.handleUpgrade(request, socket, head, (connection) =>
      websocketServer.emit("connection", connection, request),
    );
  });
  server.listen(config.port, config.host, () =>
    console.log(`syncroom-yjs listening on ${config.host}:${config.port}`),
  );
  function close() {
    for (const connection of websocketServer.clients)
      connection.close(1001, "Server shutdown");
    websocketServer.close();
    server.close();
  }
  return { server, websocketServer, close };
}
if (
  process.argv[1] &&
  import.meta.url === pathToFileURL(process.argv[1]).href
) {
  const runtime = startSyncServer();
  process.once("SIGTERM", runtime.close);
  process.once("SIGINT", runtime.close);
}
