# Free Yjs and CRDT setup

Syncroom no longer depends on OnlyOffice. OnlyOffice is a document server product with deployment and licensing considerations. This project now uses Yjs, an open source CRDT library, for the collaborative document model.

## What works without any account

The editor creates a `Y.Doc` with a shared `Y.Text` named `document`. Every local edit becomes a Yjs update. The update is applied to other tabs through the browser `BroadcastChannel` API and the latest text is persisted in `localStorage`.

To test it:

1. Run `pnpm dev`.
2. Open the app in two tabs in the same browser.
3. Edit the document in either tab.
4. Confirm that both tabs converge on the same text.

This is a real CRDT flow, but `BroadcastChannel` only reaches tabs in the same browser profile. It is intentionally free and local.

## Remote collaboration across devices

For different people and devices, this repository includes a small self hosted Yjs websocket service in `sync-server/`. The common provider is `y-websocket`:

```bash
cd sync-server
npm install
npm start
```

Run the provider as a separate Node process or container. It should expose a public WebSocket URL such as:

```text
ws://localhost:1234
```

Set it in Vercel:

```env
NEXT_PUBLIC_YJS_WEBSOCKET_URL=wss://sync.example.com
```

The app already uses `WebsocketProvider` when `NEXT_PUBLIC_YJS_WEBSOCKET_URL` is set. Without that variable it uses `BroadcastChannel` for same browser tabs.

## Deploy the websocket server for free on Render

Render supports WebSockets on web services. Its free service may sleep when idle, so it is suitable for learning and demos rather than guaranteed production availability.

1. Push this repository to GitHub.
2. Create a Render account and choose **New**, **Blueprint**.
3. Select the repository. Render detects `render.yaml`.
4. Deploy the `syncroom-yjs` service.
5. Copy the service URL, for example `https://syncroom-yjs.onrender.com`.
6. Convert it to a WebSocket URL: `wss://syncroom-yjs.onrender.com`.
7. Set this Vercel variable:

```env
NEXT_PUBLIC_YJS_WEBSOCKET_URL=wss://syncroom-yjs.onrender.com
```

8. Redeploy the Next app.

The same Yjs room name is used by every client, so `quiet-room` is shared across devices. In production, derive it from a document ID and authorize membership before allowing a connection.

## Other free hosting choices

- Fly.io can run the same Node process when your account has free allowance.
- Koyeb can run the `sync-server` service and supports WebSockets; check current free tier limits.
- A home server with Cloudflare Tunnel avoids a hosting bill but depends on your machine and network staying online.

Render is the simplest path for this repository because `render.yaml` is already included.

Vercel serverless functions are not a good place to run a long lived WebSocket server. Host the tiny Yjs provider on a small VPS, Fly.io, Render, Railway, or another service that supports persistent WebSockets. The provider can be open source and self hosted, so there is no OnlyOffice license involved.

## Supabase's role

Supabase remains useful for email authentication, document membership, and room metadata. It does not need to carry every keystroke. Yjs handles the CRDT updates; Supabase identifies users and stores durable metadata.

## Production checklist

- Authenticate users with Supabase before joining a room.
- Derive the Yjs room name from a database document ID, never from untrusted display text.
- Authorize room membership on the websocket provider.
- Add Yjs awareness for presence and cursor positions.
- Persist periodic Yjs snapshots or updates in Supabase Storage.
- Add JWT or another authenticated handshake for the websocket provider.
- Keep the server side Yjs provider separate from the Vercel Next.js runtime.
