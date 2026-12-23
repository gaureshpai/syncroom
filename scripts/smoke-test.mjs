import { readFile } from "node:fs/promises";

const read = (path) => readFile(new URL(`../${path}`, import.meta.url), "utf8");
const page = (
  await Promise.all(
    [
      "app/page.tsx",
      "features/workspace/workspace.tsx",
      "features/rooms/room-lobby.tsx",
      "features/rooms/room-app.tsx",
      "features/rooms/invitation.ts",
      "features/rooms/api.ts",
      "features/invites/client.ts",
      "features/auth/auth-screen.tsx",
      "features/auth/google.ts",
      "features/auth/session.ts",
      "features/auth/use-auth-session.ts",
    ].map(read),
  )
).join("\n");
const persistence = await read("lib/room-persistence.ts");
const updateApi = await read("lib/room-update-api.ts");
const css = await readFile(
  new URL("../app/globals.css", import.meta.url),
  "utf8",
);
const env = await readFile(new URL("../.env.example", import.meta.url), "utf8");
const yjsRoom = await readFile(
  new URL("../lib/yjs-room.ts", import.meta.url),
  "utf8",
);
const supabaseClient = await readFile(
  new URL("../lib/supabase.ts", import.meta.url),
  "utf8",
);
const yjsGuide = await readFile(
  new URL("../docs/YJS_SETUP.md", import.meta.url),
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
const schema = await readFile(
  new URL("../supabase/schema.sql", import.meta.url),
  "utf8",
);
const emailTemplate = await readFile(
  new URL("../supabase/email-template.html", import.meta.url),
  "utf8",
);
const inviteRoute =
  (await read("features/invites/server.ts")) +
  (await readFile(
    new URL("../app/api/invites/email/route.ts", import.meta.url),
    "utf8",
  ));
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
    yjsRoom.includes("SupabaseProvider") && !yjsRoom.includes("localStorage"),
  ],
  [
    "room access flow",
    page.includes("Create private room") &&
      page.includes("Join private room") &&
      page.includes("Share room access"),
  ],
  [
    "learning map",
    page.includes("Yjs document") && page.includes("Concurrent edits merge"),
  ],
  [
    "Supabase seam",
    supabaseClient.includes("createBrowserClient") &&
      supabaseClient.includes('storageKey: "syncroom-auth"'),
  ],
  [
    "persistent auth callback",
    supabaseClient.includes("persistSession: true") &&
      page.includes("exchangeCodeForSession") &&
      page.includes("getSession()"),
  ],
  [
    "password auth",
    page.includes("signInWithPassword") &&
      page.includes("signUp") &&
      page.includes("resetPasswordForEmail") &&
      page.includes("signInWithOAuth") &&
      page.includes("skipBrowserRedirect: true"),
  ],
  [
    "Yjs CRDT room",
    yjsRoom.includes("Y.Doc") &&
      yjsRoom.includes("SupabaseProvider") &&
      yjsRoom.includes("replaceRoomTitle") &&
      yjsRoom.includes('getMap<unknown>("metadata")') &&
      yjsRoom.includes("createRoomTitleReader") &&
      page.includes("replaceRoomText") &&
      page.includes('aria-label="Project name"'),
  ],
  [
    "Supabase environment",
    env.includes("NEXT_PUBLIC_SUPABASE_URL") &&
      env.includes("NEXT_PUBLIC_SITE_URL") &&
      (env.includes("NEXT_PUBLIC_SUPABASE_PUBLISHABLE_KEY") ||
        env.includes("NEXT_PUBLIC_SUPABASE_ANON_KEY")),
  ],
  [
    "room RPC schema",
    schema.includes("create or replace function public.create_room") &&
      schema.includes("create or replace function public.join_room") &&
      schema.includes("notify pgrst, 'reload schema'"),
  ],
  [
    "email invite flow",
    inviteRoute.includes("generateLink") &&
      inviteRoute.includes("api.resend.com/emails") &&
      page.includes("accept_room_invite") &&
      schema.includes("create or replace function public.accept_room_invite"),
  ],
  [
    "multi member sharing",
    page.includes("split(/[\\s,;]+/)") &&
      page.includes("People with access") &&
      page.includes("Send invites"),
  ],
  [
    "branded email",
    emailTemplate.includes("{{ .ConfirmationURL }}") &&
      emailTemplate.includes("icon.svg"),
  ],
  [
    "Yjs guide",
    yjsGuide.includes("Supabase Realtime") && yjsGuide.includes("Postgres"),
  ],
  ["Vercel health API", healthRoute.includes("Response.json")],
  [
    "retired API and durable persistence",
    roomRoute.includes("export async function PUT") &&
      roomRoute.includes("410") &&
      persistence.includes("this.append(") &&
      updateApi.includes("/updates") &&
      yjsRoom.includes("roomUpdateAppender(supabase)"),
  ],
  [
    "live changelog",
    page.includes("Changelog") && page.includes("document_edited"),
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
