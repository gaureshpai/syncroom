import { createServer } from "node:http";
import next from "next";

process.env.SYNCROOM_BACKEND = "sqlite";
process.env.SYNCROOM_SITE_MODE = "editor";
delete process.env.SYNCROOM_CUTOVER;
if (!process.send || !process.env.SYNCROOM_DB)
  throw Error("Run through resilience.mjs");
const app = next({ dev: false, hostname: "127.0.0.1" });
await app.prepare();
const server = createServer(app.getRequestHandler());
server.listen(0, "127.0.0.1", () => process.send(server.address().port));
process.on("disconnect", () => process.exit(1));
process.once("message", async (mode) => {
  if (mode === "crash") process.exit(17);
  server.closeAllConnections();
  server.close();
  await app.close();
  process.exit(0);
});
