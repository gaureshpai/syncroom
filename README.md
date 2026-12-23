# Syncroom

> Run browser tests in a disposable checkout. The legacy Playwright server rebuilds `.next` with fixture settings on port 3100. Never serve that build to users. Build separately with the intended environment.

One Next.js site serves both collaboration modes at `/`. The local code includes an integrated word editor. This checkout does not establish what is running on the public domains.

## Site modes

| Mode | How to select it | Accounts and documents |
| --- | --- | --- |
| Legacy | Leave SYNCROOM_SITE_MODE and SYNCROOM_CUTOVER unset, or explicitly set SYNCROOM_SITE_MODE=legacy with no cutover flag | Existing Supabase login, lobby, Y.Text workspace and room APIs. |
| Local editor | SYNCROOM_SITE_MODE=editor, SYNCROOM_BACKEND=sqlite and explicit SYNCROOM_DB, no cutover flag or Vercel environment | [Start with a new SQLite file](docs/EDITOR.md#run-locally). Local accounts and documents stay on this host. |
| Hosted editor | SYNCROOM_SITE_MODE=editor, SYNCROOM_BACKEND=supabase, SYNCROOM_CUTOVER=confirmed, matching project and site origins, server keys and verified SQL fence | [Hosted setup](docs/HOSTED.md) uses the same confirmed Auth UUID after sign-in. [Migrate and reconcile](docs/MIGRATION.md) before switching. |

The mode applies to the whole server. Users cannot choose it through a URL. Incomplete editor settings block access. Starting the site never converts data. The editor uses HTTP synchronization and blocks stale legacy writes. Avoid switching modes while tabs have pending edits.

[Editor guide](docs/GUIDE.md) · [Architecture](docs/ARCHITECTURE.md) · [Backup and tests](docs/OPERATIONS.md) · [Release and rollback](docs/RELEASE.md)

## Legacy site

Free open source collaborative document rooms by [Gauresh Pai](https://github.com/gaureshpai).

Repository: [github.com/gaureshpai/syncroom](https://github.com/gaureshpai/syncroom)

Live app: [syncroom-omega.vercel.app](https://syncroom-omega.vercel.app)

### Legacy stack

Next.js, React, TypeScript, Yjs, CRDTs, Supabase Realtime WebSockets, Supabase Postgres, Supabase Auth, and Biome.

Users authenticate with Supabase, create or join password protected rooms, and edit a shared document. Supabase Realtime WebSockets and Postgres persistence are the source of truth. It does not silently fall back to `localStorage` or browser only data.

### Start legacy mode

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

For the complete free collaboration setup, see [YJS_SETUP.md](docs/YJS_SETUP.md).
For an authorized legacy installation, rehearse `supabase/schema.sql` in a disposable restoration first. It includes upgrades through 008 and can be rerun. Back up and rehearse first; close old editor tabs during cutover. See [the rollout runbook](docs/ROLLOUT.md) for deployment and hosted verification. SQL does not configure Vercel secrets, Auth redirects or email.

### Legacy environment variables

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

The Vercel API is intentionally separate from realtime transport. Vercel serves the UI and health check; Supabase Realtime owns WebSocket updates and Supabase Postgres owns durable Yjs state. See [YJS_SETUP.md](docs/YJS_SETUP.md).

## Verification commands

```bash
pnpm check        # TypeScript
pnpm lint         # Biome linter
pnpm format:check # Biome formatter validation
pnpm test         # Executable unit and PostgreSQL regression tests
pnpm build        # Production build
```

Run `pnpm test:e2e` for legacy browser coverage, `pnpm test:editor` for editor browser coverage and `pnpm test:editor-unit` for editor regressions. After building, use `pnpm test:hosted` and `pnpm test:cutover` with disposable PostgreSQL fixtures. See [operations](docs/OPERATIONS.md#run-the-checks) for prerequisites.

## Legacy room flow

1. Sign in with a confirmed Supabase account.
2. Create a room to receive a generated room code and password, or enter credentials for an existing room.
3. Share both values with collaborators. The database stores only a password hash.
4. Edit the empty shared document. Yjs merges concurrent changes and Supabase persists the encoded document state.
5. Use Members and Changelog to inspect live authenticated room data.

Legacy data flow

1. Keep the Yjs `Y.Doc` and `Y.Text` as the source of collaborative truth.
2. Supabase Realtime carries Yjs updates between different devices.
3. Use Supabase Auth identity for each collaborator.
4. Yjs awareness provides the live room presence channel.

The important boundary is intentional: Vercel serves the app, while Supabase provides the realtime WebSocket and durable database.

## Commands

Run `pnpm install`, then `pnpm dev`.

Run `pnpm check`, `pnpm test`, and `pnpm build` before deployment.

## Audit verification

See [docs/AUDIT.md](docs/AUDIT.md) for the PR stack, migration sequence, actual test results and deployment limitations. Run `pnpm test:e2e` after `approved installation of the matching Chromium build` for browser regressions against a production build with simulated backend services.
