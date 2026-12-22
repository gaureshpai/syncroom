# Syncroom

[Review the separate editor candidate](editor-v2/README.md). The root application and deployment still use the existing workspace and room APIs. The candidate has independent setup and tests.

Free open source collaborative document rooms by [Gauresh Pai](https://github.com/gaureshpai).

Repository: [github.com/gaureshpai/syncroom](https://github.com/gaureshpai/syncroom)

Live app: [syncroom-omega.vercel.app](https://syncroom-omega.vercel.app)

## Stack

Next.js, React, TypeScript, Yjs, CRDTs, Supabase Realtime WebSockets, Supabase Postgres, Supabase Auth, and Biome.

Syncroom is a Vercel ready collaborative document app. Users authenticate with Supabase, create or join password protected rooms, and edit a shared document. Supabase Realtime WebSockets and Postgres persistence are the source of truth. It does not silently fall back to `localStorage` or browser only data.

## Start immediately

```bash
pnpm install
pnpm dev
```

Copy `.env.example` to `.env.local` and set:

```env
NEXT_PUBLIC_SUPABASE_URL=https://your-project.supabase.co
NEXT_PUBLIC_SITE_URL=https://your-deployment.vercel.app
NEXT_PUBLIC_SUPABASE_PUBLISHABLE_KEY=your-publishable-key
SUPABASE_SERVICE_ROLE_KEY=your-server-only-service-role-key
```

Run `pnpm dev` and open `http://localhost:3000`. The SQL setup is in
[`supabase/schema.sql`](supabase/schema.sql).

For the complete free collaboration setup, see [YJS_SETUP.md](YJS_SETUP.md).
For a fresh or existing Syncroom database, run the entire `supabase/schema.sql` once in Supabase SQL Editor. It includes upgrades through 008 and can be rerun. Back up and rehearse first; close old editor tabs during cutover. See [the rollout runbook](docs/ROLLOUT.md) for deployment and hosted verification. SQL does not configure Vercel secrets, Auth redirects or email.

## Environment variables

| Variable | Required | Purpose |
| --- | --- | --- |
| `NEXT_PUBLIC_SUPABASE_URL` | Yes | Supabase project URL |
| `NEXT_PUBLIC_SUPABASE_PUBLISHABLE_KEY` | Yes | Supabase browser key |
| `NEXT_PUBLIC_SUPABASE_ANON_KEY` | No | Legacy browser-key fallback |
| `SUPABASE_SERVICE_ROLE_KEY` | Yes | Server only key for validated document saves and invitations |

The app requires the URL and publishable key. It asks every visitor to sign in before showing room controls; password and email link flows are supported. The app never expects a service role key in the browser.

The editor uses a real Yjs `Y.Doc` and `Y.Text`. `SupabaseProvider` sends CRDT updates over Supabase Realtime WebSockets, and `RoomPersistence` stores immutable Yjs updates in Postgres through an authenticated server validation route. No OnlyOffice license or separate WebSocket server is required.

## Vercel backend

The Next.js app includes deployed serverless routes:

| Route | Purpose |
| --- | --- |
| `GET /api/rooms/:roomId/updates` | Authenticated read-only member/append readiness gate |
| `POST /api/rooms/:roomId/updates` | Authenticated, validated immutable Yjs append |
| `GET /api/health` | Bounded readiness probe; transport remains unverified |
| `GET /api/rooms/:roomId` | Retired (410); use authenticated Yjs collaboration |
| `PUT /api/rooms/:roomId` | Retired (410); plain-text writes discard CRDT history |

The Vercel UI is intentionally not editable until Supabase Realtime and the authenticated server append-readiness check are configured. This prevents false claims that a document is saved when it is not. To enable the complete production path:

1. Create a Supabase project.
2. Run [`supabase/schema.sql`](supabase/schema.sql) in the Supabase SQL editor.
3. In Vercel project settings, add `NEXT_PUBLIC_SUPABASE_URL` and `NEXT_PUBLIC_SUPABASE_PUBLISHABLE_KEY` and server-only `SUPABASE_SERVICE_ROLE_KEY` for Preview and Production.
4. Redeploy the project.

`SUPABASE_SERVICE_ROLE_KEY` is used only on the server for validated document writes, readiness probing and email invitations; never prefix it with `NEXT_PUBLIC_` or commit it. The browser uses the public key for Auth, membership RPCs, Realtime and update reads. Direct browser appends are forbidden; the server validates Yjs framing and verifies the session before calling the service-only append RPC.

Set Supabase Auth's site URL and redirect allow list to `NEXT_PUBLIC_SITE_URL`.
The branded magic link template is in [`supabase/email-template.html`](supabase/email-template.html); paste it into Supabase Dashboard → Authentication → Email Templates → Magic Link.

The Vercel API is intentionally separate from realtime transport. Vercel serves the UI and health check; Supabase Realtime owns WebSocket updates and Supabase Postgres owns durable Yjs state. See [YJS_SETUP.md](YJS_SETUP.md).

## Verification commands

```bash
pnpm check        # TypeScript
pnpm lint         # Biome linter
pnpm format:check # Biome formatter validation
pnpm test         # Executable unit and PostgreSQL regression tests
pnpm build        # Production build
```

The same commands run in `.github/workflows/ci.yml` on pushes to `master` and on pull requests. Vercel can deploy this project with the default Next.js build settings.

## Production room flow

1. Sign in with a Supabase magic link.
2. Create a room to receive a generated room code and password, or enter credentials for an existing room.
3. Share both values with collaborators. The database stores only a password hash.
4. Edit the empty shared document. Yjs merges concurrent changes and Supabase persists the encoded document state.
5. Use Members and Changelog to inspect live authenticated room data.

The production learning path is:

1. Keep the Yjs `Y.Doc` and `Y.Text` as the source of collaborative truth.
2. Supabase Realtime carries Yjs updates between different devices.
3. Use Supabase Auth identity for each collaborator.
4. Yjs awareness provides the live room presence channel.

The important boundary is intentional: Vercel serves the app, while Supabase provides the realtime WebSocket and durable database.

## Commands

Run `pnpm install`, then `pnpm dev`.

Run `pnpm check`, `pnpm test`, and `pnpm build` before deployment.

## Audit verification

See [docs/AUDIT.md](docs/AUDIT.md) for the PR stack, migration sequence, actual test results and deployment limitations. Run `pnpm test:e2e` after `pnpm exec playwright install chromium` for browser regressions against a production build with simulated backend services.
