# Syncroom technical architecture

[Supabase setup and architecture](HOSTED.md) · [Migration and rollback](MIGRATION.md) · [Earlier test results and current commands](VERIFICATION.md)

This guide covers the editor with SQLite. The site starts in legacy mode unless you select the editor explicitly. See [site modes](../README.md#site-modes) before starting.

Everyone opens the same server. Each browser edits its own copy immediately. The server saves accepted changes to disk and sends each browser the changes it lacks. A user can keep writing through a short outage after opening a document.

[Setup](EDITOR.md) · [Operations and recovery](OPERATIONS.md) · [Audit and test evidence](EDITOR_SYNC.md)

## Site routing and identity

[The homepage](../app/page.tsx) chooses the workspace for each request. [Server configuration](../lib/site-mode.ts) leaves legacy traffic on RoomApp unless editor mode is selected. The legacy path uses its existing browser Supabase session, Realtime and trusted room routes. In editor mode the same site serves the editor and the /api/local, /api/files and /api/auth/callback handlers. Legacy room and invitation handlers reject stale requests. Inactive handlers must not serve as alternate write paths.

Hosted editor access requires [the cutover check](../lib/cutover.ts) to observe a positive database fence. Startup never imports rows. Users sign in again through the server for a verified Supabase UUID. The migration maps that UUID to membership and converts legacy Y.Text into a new XML document. A recovered old update needs comparison against its original baseline before any manual merge. See [migration](MIGRATION.md) and [device reports](RECONCILIATION.md).

## Runtime and ownership

```mermaid
flowchart TD
  A["Browser A · Tiptap and Y.Doc"] <--> S["Next.js · POST /api/local"]
  B["Browser B · Tiptap and Y.Doc"] <--> S
  A <--> LA["Browser A · pending edits"]
  B <--> LB["Browser B · pending edits"]
  S --> U["Session and membership checks"]
  U --> M["Room operations and Yjs merge"]
  M <--> D[("SQLite on persistent disk")]
  H["GET /api/health"] --> D
```

| Responsibility | Implementation |
| --- | --- |
| Load the browser workspace without running the editor during server rendering | [Page](../app/page.tsx) and [workspace](../components/Syncroom.tsx) |
| Bind rich text, undo, comments and cursor decorations to Yjs | [Editor](../components/Editor.tsx) |
| Queue edits, exchange document differences and report save status | [Room hook](../lib/use-room.ts) |
| Parse JSON, check origin and authenticate requests | [Request handler](../app/api/local/route.ts) and [authentication](../lib/server/auth.ts) |
| Authorize room actions and merge documents | [Room service](../lib/server/rooms.ts) |
| Open SQLite, initialize tables and commit or roll back writes | [Database](../lib/server/database.ts) |

The running app uses same-origin HTTP polling. The legacy WebSocket server, Supabase schema and Render configuration are outside this path. The browser needs no database credentials.

## What happens when someone types

1. On room creation the server inserts one paragraph into the Y.Doc XML fragment `content`. Every participant starts from the same paragraph identity. Tiptap binds to that fragment. The Y.Map named `comments` stores notes and selected quotes. Room titles and permissions live in SQL.
2. The browser sends a `sync` action with `roomId`, `userId`, a per-tab `clientId`, `cursor`, a base64 Yjs state vector and an optional base64 `update`. The vector summarizes the Yjs operations already present. Cursor positions are relative to document content so they can move with edits.
3. The server matches the account to the cookie, starts a SQLite write transaction and checks membership. It loads the current state into a new Y.Doc, applies an authorized update, checks the shared roots and top-level XML elements, and computes the missing operations for the caller.
4. On the first write it records the previous state as a baseline. It appends the incoming bytes once per room and digest, then saves the merged snapshot. The transaction also records presence and any activity. The API responds after commit with `role`, `peers` and `update`.
5. The browser applies remote changes without queuing them again. Reopening a room or regaining edit access replays each valid local slot independently. Unreadable slots stay on the device with a warning. The dashboard lists rooms with queued edits only for the current account and backend. It removes only the acknowledged batch. Edits made during the request remain queued. If the response was lost, Yjs can merge the same operations again without duplicating the text.

A tab normally waits 450 ms after each response. The first waiting edit shortens the delay to 90 ms when idle. A remaining batch schedules another exchange after 20 ms. Local requests time out after 12 seconds. Hosted sync has a shared 30-second server deadline and a 60-second client deadline. Network failures retry after 1.6 seconds, and the browser's online event requests an immediate retry. These are scheduling intervals, not latency guarantees.

## Changing what a document can contain

An editor deletes content it does not recognize, and that deletion reaches everyone. Every sync therefore carries the [editor version](../lib/editor-version.ts), and the server refuses a tab whose version differs from its own before reading or saving anything. The tab asks for a reload and keeps its unsent edits. Raise the version in the same change that adds a node, mark or attribute to [the content extensions](../lib/editor-extensions.ts). A unit test fails if you forget. If the host can keep serving an older deployment to open tabs, turn that off before shipping a new version.

## Uploading a Word document

The [reader](../lib/docx/convert.ts) runs in the browser, because a file with pictures is far larger than a hosted request may be. It unpacks one part at a time with a size limit, converts the main part to editor content and checks that against the editor's own schema. Links keep only web and mail addresses, and fonts and colors only plain names and values, since they end up in the page.

The create action then takes the finished Yjs state as `state`. The server applies it to an empty document and refuses other shared roots, comments, incomplete updates and anything over the limit, so a text-only upload is saved whole or not at all. Pictures follow one by one through /api/files. If one fails, or the person cancels or leaves, the browser deletes the new room. A crash at that moment can leave a document with missing pictures.

A picture node stores only a file name. The [name](../lib/pictures.ts) decides the type it is served with, so the bytes can never run as a page. Reading one requires current membership of the room. SQLite keeps pictures in its pictures table and hosted mode in the private bucket. Restoring a version copies them to the new room.

Document bytes over 100,000 travel compressed inside the JSON, marked `packed`. The server limits what they may unpack to.

## API and permissions

The client sends JSON objects with an `action` field to `POST /api/local`. Errors return an `error` string. The server uses salted scrypt password hashes and stores token digests. The session cookie lasts 30 days, is HttpOnly and SameSite=Lax, and uses Secure on HTTPS.

| Action | Access and effect |
| --- | --- |
| signup, login, session, logout | Create or inspect a local session, or invalidate its token. Email ownership is unverified. |
| list, create | A signed-in user sees their rooms and owns rooms they create. |
| join | A valid room ID and password admit a new editor. A link can grant viewer or editor access. |
| room, sync | Members can read. Only editors and owners can send document updates, including comments. |
| rename, invite, access, delete | Owner only. The access action cannot change the owner. |
| leave | Editors and viewers can leave. Leaving or removal requires an invitation to rejoin. |

An invitation expires after 24 hours. Successful redemption consumes it even when the member already has sufficient access. Removing someone or setting their role to viewer invalidates all outstanding links for the room. A password holder can still create another unverified account. Use invitation-only rooms for sensitive work.

## Data lifetime and limits

| Storage | Contents and retention |
| --- | --- |
| users, sessions | Local identity, password hashes and expiring sessions. |
| rooms, members, invites | Title, encoded snapshot, optional password hash, roles and expiring grants. |
| updates | Baseline and accepted batches. Replay by ascending id per room. No automatic pruning or restore UI. |
| activity, presence | The room view returns the latest 50 events. Edit activity is grouped per user over one minute. Sync removes presence older than 12 seconds. |
| Browser localStorage | Pending updates keyed by account, room, client and sequence. After fresh write authorization, reopening the room replays remaining entries for that account and room on the same origin. |

Deleting a room cascades to its history and related records. Device copies and backups remain. Local storage has no application-level encryption. Revocation prevents future authorized reads and writes but cannot erase previously received content.

The request limit is 12,000,000 bytes and the encoded document limit is 8,000,000 bytes. SQLite serializes writes, including presence updates. A poll names the last update its tab holds and skips the snapshot when nothing is newer. Each save still decodes and rewrites it. Large documents and many active tabs increase CPU use, lock contention and disk traffic. A [two-minute run with 16 clients](EDITOR_SYNC.md#sustained-writes) measured 35.12 writes per second. The maximum safe load is unknown. The server signs each new comment with the account that sent it, restores a saved comment that someone else edits or removes, and drops malformed ones. Only its author or the room owner can resolve a comment. Comments saved before authors were recorded can still be resolved by any editor. Other shared content receives structural checks without a complete schema, so treat editors as trusted collaborators.
