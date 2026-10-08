# Free Yjs and CRDT setup

Syncroom no longer depends on OnlyOffice. OnlyOffice is a document server product with deployment and licensing considerations. This project now uses Yjs, an open source CRDT library, for the collaborative document model.

## The required collaboration path

The editor creates a `Y.Doc` with a shared `Y.Text` named `document`. Every edit becomes a Yjs CRDT update and is sent through `WebsocketProvider` to the server. The browser never uses `localStorage` as document persistence.

The included server uses `@y/websocket-server` and LevelDB persistence:

```bash
cd sync-server
npm install
npm start
```

Run the provider as a separate Node process or container. It should expose a public WebSocket URL such as:

```text
ws://localhost:1234
```

Set it in `.env.local` for local development or in Vercel:

```env
NEXT_PUBLIC_YJS_WEBSOCKET_URL=wss://sync.example.com
```

The app requires this variable. Without it, the editor is locked and reports that the WebSocket server is required. This fail closed behavior avoids presenting unsaved local text as a collaborative document.

The server uses `YPERSISTENCE=./data` by default. A reconnect or server restart restores the Yjs document from that LevelDB directory. The host must provide durable disk storage for persistence across machine or container replacement.

## Deploy the websocket server for free on Render

Render supports WebSockets on web services. Its free service may sleep when idle, and its ephemeral filesystem must not be used for durable documents. Use a host with a persistent disk for the `./data` directory.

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

If the hosting plan does not provide persistent disk, it can still demonstrate live CRDT transport but it does not satisfy durable document storage. Do not call that deployment production persistent.

The same Yjs room name is used by every client, so `quiet-room` is shared across devices. In production, derive it from a document ID and authorize membership before allowing a connection.

## Other free hosting choices

- Fly.io can run the same Node process when your account has free allowance.
- Koyeb can run the `sync-server` service and supports WebSockets; check current free tier limits.
- A home server with Cloudflare Tunnel avoids a hosting bill but depends on your machine and network staying online.

Render is the simplest path for this repository because `render.yaml` is already included.

Vercel serverless functions are not a good place to run a long lived WebSocket server. Host the Yjs provider on a small VPS, Fly.io, Render with persistent disk, Railway with a persistent volume, or another service that supports both persistent WebSockets and durable storage. The provider is open source, so there is no OnlyOffice license involved.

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
