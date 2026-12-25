// The production build behind a loopback port, for live-fixture.mjs.
import { once } from "node:events";
import { createServer } from "node:http";
import next from "next";

if (!process.send) throw Error("Run through live-fixture.mjs");
process.once("disconnect", () => process.exit(1));
let handle;
const server = createServer((req, res) => handle(req, res));
server.listen(0, "127.0.0.1");
await once(server, "listening");
// Both origins must match before Next reads its configuration.
const site =
  process.env.TEST_CANONICAL_SITE ||
  "http://127.0.0.1:" + server.address().port;
process.env.SYNCROOM_SITE_URL = site;
process.env.NEXT_PUBLIC_SITE_URL = site;
const app = next({ dev: false, hostname: "127.0.0.1" });
await app.prepare();
handle = app.getRequestHandler();
process.send("http://127.0.0.1:" + server.address().port);
