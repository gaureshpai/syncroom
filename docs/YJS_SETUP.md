# Free Yjs, CRDT, WebSocket, and persistence setup

This document covers legacy mode. For the integrated word editor see [site modes](../README.md#site-modes) and [editor architecture](ARCHITECTURE.md).

Syncroom uses Supabase as the free hosted WebSocket and persistence layer. The
`@supabase-labs/y-supabase` provider uses Supabase Realtime broadcasts for live
Yjs updates. The authenticated server validates and appends immutable Yjs deltas
in Supabase Postgres.

## Configure Supabase

1. Use an empty, isolated Supabase project. For existing data, first follow the [legacy rollout checklist](ROLLOUT.md).
2. Open the Supabase SQL editor.
3. Run [`supabase/schema.sql`](../supabase/schema.sql).
4. Copy the project URL and publishable key from **Project Settings**, **API**.
5. Create `.env.local`:

```env
NEXT_PUBLIC_SUPABASE_URL=https://your-project.supabase.co
NEXT_PUBLIC_SITE_URL=https://your-deployment.vercel.app
NEXT_PUBLIC_SUPABASE_PUBLISHABLE_KEY=your-publishable-key
SUPABASE_SERVICE_ROLE_KEY=your-server-only-service-role-key
```

6. Start the app with `pnpm dev`.

Sign in with Supabase, then create or join a
room with its code and password. The editor remains locked until the room is
authorized, the authenticated server append-readiness check succeeds, and the
Realtime provider reports `synced`. Missing server credentials or SQL keeps editing
disabled. Run the entire `supabase/schema.sql` for fresh or existing databases (includes upgrades 001–008); follow
[the rollout runbook](ROLLOUT.md) for backup, staging and coordinated cutover.

## Deploy to Vercel

Configure each environment with its own project URL, publishable key, site URL and server-only service-role key. Keep production credentials out of previews. No custom WebSocket server URL is needed:

```env
NEXT_PUBLIC_SUPABASE_URL=https://your-project.supabase.co
NEXT_PUBLIC_SITE_URL=https://your-deployment.vercel.app
NEXT_PUBLIC_SUPABASE_PUBLISHABLE_KEY=your-publishable-key
SUPABASE_SERVICE_ROLE_KEY=your-server-only-service-role-key
```

Supabase Realtime is the WebSocket transport. Supabase Postgres is the durable
document store. Vercel hosts the Next.js UI, authenticated append/readiness routes and health API.

## What is happening in Yjs

1. Each browser creates a `Y.Doc` and shared `Y.Text` named `document`.
2. A local edit becomes a Yjs update with a client identity.
3. `SupabaseProvider` broadcasts the update over a Supabase Realtime channel.
4. Other clients apply the update to their Y.Doc and converge through CRDT
   rules.
5. `RoomPersistence` debounces immutable deltas into `public.yjs_updates`.
   Existing `yjs_documents` rows are read-only seeds. Apply migrations 001–008
   to existing deployments: 003 retires snapshot writes, 006 makes appends
   server-only, and 007 adds a read-only member/append-capability probe.
6. A later browser session merges the seed and paged delta log and verifies the
   server write path before editing.
   Acknowledged inserts drive the saved indicator. Ten-second polling repairs
   missed broadcasts. Log retention/compaction remains an operational follow-up.

## Security note

The SQL creates private room membership policies based on `auth.uid()`. Private Realtime broadcasts use `room:<id>` channels with send and receive
membership policies on `realtime.messages`. Apply migration 002 before using
this client on an existing database. Public channel table RLS alone does not
authorize broadcast traffic. Room
password verification happens inside security definer RPCs using a bcrypt hash;
the password hash is never returned to the browser.

The service-role key is mandatory on the server for every save and readiness
probe. It is not needed by the browser; never commit it or expose it as a
`NEXT_PUBLIC_` variable. Both server routes verify the caller with Supabase Auth.
The readiness probe checks membership and append execution without inserting
rows; actual saves additionally validate the Yjs payload.

## Optional self hosted server

The repository also keeps `sync-server/` as an optional Node and LevelDB
implementation for learning or private hosting. Render free services support
WebSockets but have ephemeral filesystems, so they do not provide durable
LevelDB persistence. Use Supabase Realtime for the free persistent deployment
path unless you have a host with a persistent volume.

### Optional server access

The server binds to 127.0.0.1 by default and refuses to start without
`SYNCROOM_WS_TOKEN` (at least 32 random characters) and `SYNCROOM_WS_ORIGINS`
(comma-separated exact browser origins). Connect with subprotocols
`["syncroom", token]` to `/abcdefgh`; URL query credentials are rejected.
Never embed the shared secret in a public frontend. This is a private-hosting
access gate, not Supabase per-user membership. Per-room JWT authorization,
TLS termination and a persistent volume remain deployment responsibilities.
`/health` is liveness only. No Render settings were changed by this audit.

