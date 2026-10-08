import { readFile } from "node:fs/promises";

const page = await readFile(
  new URL("../app/page.tsx", import.meta.url),
  "utf8",
);
const css = await readFile(
  new URL("../app/globals.css", import.meta.url),
  "utf8",
);
const env = await readFile(new URL("../.env.example", import.meta.url), "utf8");
const yjsRoom = await readFile(
  new URL("../lib/yjs-room.ts", import.meta.url),
  "utf8",
);
const yjsGuide = await readFile(
  new URL("../YJS_SETUP.md", import.meta.url),
  "utf8",
);
const healthRoute = await readFile(
  new URL("../app/api/health/route.ts", import.meta.url),
  "utf8",
);
const roomRoute = await readFile(
  new URL("../app/api/rooms/[roomId]/route.ts", import.meta.url),
  "utf8",
);
const websocketServer = await readFile(
  new URL("../sync-server/server.mjs", import.meta.url),
  "utf8",
);
const websocketPackage = await readFile(
  new URL("../sync-server/package.json", import.meta.url),
  "utf8",
);
const checks = [
  ["document editor", page.includes('aria-label="Document content"')],
  [
    "websocket-only transport",
    yjsRoom.includes("new WebsocketProvider") &&
      !yjsRoom.includes("localStorage"),
  ],
  ["invite flow", page.includes("Invite people")],
  [
    "learning map",
    page.includes("Yjs document") && page.includes("CRDT merge"),
  ],
  [
    "Supabase seam",
    (
      await readFile(new URL("../lib/supabase.ts", import.meta.url), "utf8")
    ).includes("createBrowserClient"),
  ],
  [
    "Yjs CRDT room",
    yjsRoom.includes("Y.Doc") &&
      yjsRoom.includes("WebsocketProvider") &&
      page.includes("replaceRoomText"),
  ],
  ["Yjs environment", env.includes("NEXT_PUBLIC_YJS_WEBSOCKET_URL")],
  ["Yjs guide", yjsGuide.includes("LevelDB") && yjsGuide.includes("WebSocket")],
  ["Vercel health API", healthRoute.includes("NextResponse.json")],
  [
    "Room persistence API",
    roomRoute.includes("export async function PUT") &&
      roomRoute.includes("upsert"),
  ],
  [
    "Comment composer",
    page.includes('aria-label="Comment"') && page.includes("addComment"),
  ],
  [
    "persistent websocket server",
    websocketServer.includes("YPERSISTENCE") &&
      websocketServer.includes("setupWSConnection"),
  ],
  ["server persistence dependency", websocketPackage.includes('"y-leveldb"')],
  ["responsive layout", css.includes("@media (max-width: 600px)")],
];
const failed = checks.filter(([, result]) => !result);
for (const [name, result] of checks)
  console.log(`${result ? "PASS" : "FAIL"} ${name}`);
if (failed.length) process.exitCode = 1;
