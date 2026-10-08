# Syncroom

Free open source collaborative document learning sandbox by [Gauresh Pai](https://github.com/gaureshpai).

Repository: [github.com/gaureshpai/syncroom](https://github.com/gaureshpai/syncroom)

Live demo: [syncroom-omega.vercel.app](https://syncroom-omega.vercel.app)

## Stack

Next.js, React, TypeScript, Yjs, CRDTs, Supabase Auth, Biome, and a self hosted Yjs WebSocket provider.

Syncroom is a small Vercel ready learning sandbox for collaborative documents. The document editor uses a persistent Yjs WebSocket server as its only source of truth. It does not silently fall back to `localStorage` or a browser only demo.

## Start immediately

```bash
pnpm install
pnpm dev
```

Start the WebSocket server first, then open `http://localhost:3000`:

```bash
cd sync-server
npm install
npm start
```

In another terminal, copy `.env.example` to `.env.local` and set:

```env
NEXT_PUBLIC_YJS_WEBSOCKET_URL=ws://localhost:1234
```

For the complete free collaboration setup, see [YJS_SETUP.md](YJS_SETUP.md).

## Environment variables

| Variable | Required for demo | Purpose |
| --- | --- | --- |
| `NEXT_PUBLIC_SUPABASE_URL` | No | Supabase project URL |
| `NEXT_PUBLIC_SUPABASE_ANON_KEY` | No | Supabase browser key |
| `SUPABASE_SERVICE_ROLE_KEY` | No | Server only key for optional room metadata |
| `NEXT_PUBLIC_YJS_WEBSOCKET_URL` | Yes | Persistent Yjs WebSocket provider |

When both Supabase values exist, the account modal uses Supabase magic link authentication. When either value is missing, it closes in local demo mode. The app never expects a service role key in the browser.

The editor uses a real Yjs `Y.Doc` and `Y.Text`. `WebsocketProvider` sends CRDT updates to the server, and the server persists them in LevelDB. No OnlyOffice license or external document server is required.

## Vercel backend

The Next.js app includes deployed serverless routes:

| Route | Purpose |
| --- | --- |
| `GET /api/health` | Reports API, persistence, and transport mode |
| `GET /api/rooms/:roomId` | Loads a room document when Supabase is configured |
| `PUT /api/rooms/:roomId` | Saves a room document when Supabase is configured |

The Vercel UI is intentionally not editable until `NEXT_PUBLIC_YJS_WEBSOCKET_URL` points to a reachable server. This prevents false claims that a document is saved when it is not. To enable the complete production path:

1. Create a Supabase project.
2. Run [`supabase/schema.sql`](supabase/schema.sql) in the Supabase SQL editor.
3. In Vercel project settings, add `NEXT_PUBLIC_SUPABASE_URL`, `NEXT_PUBLIC_SUPABASE_ANON_KEY`, and `SUPABASE_SERVICE_ROLE_KEY` for Preview and Production.
4. Deploy `sync-server` to a WebSocket capable host with persistent disk.
5. Add `NEXT_PUBLIC_YJS_WEBSOCKET_URL=wss://your-host.example.com` to Vercel.
6. Redeploy the project.

`SUPABASE_SERVICE_ROLE_KEY` is read only by the server route and must never be prefixed with `NEXT_PUBLIC_` or committed. The browser only needs the public URL and anon key for the optional magic link login modal.

The Vercel API is intentionally separate from realtime transport. Vercel serves the UI and health check; the long lived Yjs WebSocket server owns document updates and LevelDB persistence. See [YJS_SETUP.md](YJS_SETUP.md) for deployment requirements.

## Verification commands

```bash
pnpm check        # TypeScript
pnpm lint         # Biome linter
pnpm format:check # Biome formatter validation
pnpm test         # Dependency free UI contract smoke test
pnpm build        # Production build
```

The same commands run in `.github/workflows/ci.yml` on pushes to `main` and on pull requests. Vercel can deploy this project with the default Next.js build settings.

## What is real and what is intentionally simulated

The editor, persistent Yjs WebSocket room, CRDT updates, room shell, presence cues, comments, activity view, invite preview, responsive layout, and Supabase browser client seam are implemented. Presence and comments are sample room data; the document itself is server backed.

The production learning path is:

1. Keep the Yjs `Y.Doc` and `Y.Text` as the source of collaborative truth.
2. Connect Yjs to a self hosted `y-websocket` provider for different devices.
3. Use Supabase Auth identity for each collaborator.
4. Add Yjs awareness for live cursors, presence, and selections.

The important boundary is intentional: Vercel serverless functions are a good fit for auth and persistence, but a long lived websocket process should be hosted by a realtime provider.

## Commands

Run `pnpm install`, then `pnpm dev`.

Run `pnpm check`, `pnpm test`, and `pnpm build` before deployment.
