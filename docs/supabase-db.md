# Hosted document storage

[standalone-v2.sql](../supabase/standalone-v2.sql) sets up an isolated document store for Syncroom. The legacy schema permits direct document writes by members. This schema keeps the document snapshot, replay log, and membership checks behind one server-only function.

## Installation

Use a disposable restore. The health probe checks schema availability. Hosted editor admission additionally requires `select public.syncroom_v2(null, '{"action":"cutover"}');` to return `{"fenced":true}` after a [reviewed migration](MIGRATION.md). An empty schema cannot satisfy this requirement.

1. Back up the target project. Use the Supabase SQL editor as the database owner and run the complete SQL file as one transaction. Supabase Auth, the standard Supabase API roles, and the public Data API schema are required. The installer enables pgcrypto when absent and leaves an existing installation in its current schema.
2. Keep `syncroom_v2_private` out of the Data API's exposed schemas. Leave RLS enabled on all eight application tables. The service role needs execute permission on `public.syncroom_v2(uuid,jsonb)` only. The SQL grants this explicitly and revokes execution from anonymous and authenticated browser roles.
3. Configure `SYNCROOM_SUPABASE_SECRET_KEY` exclusively on the Next.js server. Restrict access to that credential. It authorizes privileged operations across the Supabase project. Keep it out of browser bundles, public environment variables, logs and client errors.
4. In the SQL editor, verify the installation. Expect an object with `ok` set to true, then `false`, `false`, `true` in the three privilege columns.

```sql
select public.syncroom_v2(null, '{"action":"health"}');
select has_function_privilege('anon','public.syncroom_v2(uuid,jsonb)','execute') as anonymous,
       has_function_privilege('authenticated','public.syncroom_v2(uuid,jsonb)','execute') as browser,
       has_function_privilege('service_role','public.syncroom_v2(uuid,jsonb)','execute') as server;
```

Reapplying this version preserves existing v2 rows. The script does not migrate SQLite files or the legacy Supabase tables. It leaves prior policies, functions and publications in place. Keep legacy credentials and data under their existing access controls. A switch to this backend starts with a separate list of rooms. Reverting the application configuration leaves hosted data intact.

## Server contract

Call the RPC using the server credential and named arguments `p_actor` and `p_input`. The actor UUID must come from a verified Supabase session. The RPC trusts the server to verify identity and checks the current Auth record for a confirmed, nonblank email on every operation except health. Reject client-supplied actor overrides, check the sync user ID against the session, and allow only the intended browser operations. Never forward arbitrary actions or permit a browser to submit a snapshot or call `commit`. Use TLS and omit request bodies from logs because they can contain passwords, tokens and document content.

| Action inside p_input | Input and behavior |
| --- | --- |
| health | A null actor is allowed for this action. Verifies table access. |
| list, room | List active memberships or send roomId for a snapshot of members and the latest 50 activity rows. |
| create | Send title, optional password and a server-generated base64 Yjs seed in state. Version zero contains that exact seed. |
| join | Supply token, or roomId and password for editor access. A removed member needs a fresh invitation. |
| rename, invite, access, delete | Owner only. Invite requires email and an editor or viewer role. It returns a token. Access takes userId and role, including remove. |
| leave | A non-owner leaves. Presence is cleared and password reentry is blocked. |
| sync | Send roomId, clientId, optional cursor and a writing boolean. Returns role, peers, version and base64 state. Presence expires after 12 seconds and is cleaned up on the next sync in that room. |
| commit | Internal only. Send roomId, version from sync, merged state and original update. Both byte strings use padded standard base64. Returns the committed version. |

Expected domain failures return JSON with `error` and numeric `status`. Inspect these fields even on HTTP 200. Treat transport errors and unexpected database failures as unacknowledged writes.

## Invitations

The recipient must be someone other than the owner. The RPC normalizes email addresses by trimming spaces and comparing lowercase forms. It stores the recipient and a digest of a random, single-use token. The raw token is returned to the caller for sharing. The SQL does not send email. Invitations expire after 24 hours.

A join uses the current confirmed email from Supabase Auth. An email supplied by the joining browser cannot establish identity. A mismatched account, an unconfirmed account, or a legacy link without a recipient cannot redeem the token. A failed check leaves the intended recipient's link unused. The first valid join consumes it under the room lock.

A new link replaces an earlier one for that room and address. Changing a member's role, removing them, or leaving invalidates pending invitations for that room and the member's current address. Other recipients keep their links. A removed user cannot reenter with a room password. The owner can issue a fresh invitation to grant access again.

## Concurrent changes and recovery

The server validates and merges Yjs updates in memory. PostgreSQL treats the bytes as opaque. A commit locks the room row and rechecks current membership before comparing the supplied version with the stored version. On 409, reload the latest state, merge the same pending bytes into it, recompute the response delta and retry with the new version. Bound retries and preserve unacknowledged work on failure. On 403, stop writes and refresh permissions. Reply to the browser only after a successful commit.

Each changed snapshot advances one version. The database saves its update, snapshot and activity together. Exact retries leave version and timestamp unchanged. A separate sync can refresh presence even when a later commit fails. For an audit, read `syncroom_v2_private.updates` for one room ordered by version. Apply the baseline and each subsequent payload to a fresh Y.Doc, then compare its encoded state with the rooms row in the same consistent database snapshot. The activity list groups frequent edits and cannot reconstruct the document.

The stored snapshot limit is 8,000,000 bytes. Allow for base64 expansion and two binary fields in a commit. Hosting providers may impose smaller request limits. History grows with each accepted change. Include the private schema and Auth records in coordinated backups. Deleting a room, or deleting its owning Auth account, cascades through that room's history and memberships.

## Repeatable database test

From the repository root, run the following with Node, project dependencies, Docker, and an existing local PostgreSQL 16 image.

```sh
docker image inspect postgres:16 --format "{{.Id}}"
node scripts/test-supabase-db.mjs
```

The [test harness](../scripts/test-supabase-db.mjs) uses a uniquely named disposable container with `--pull=never --network none --rm`, no published ports and no host mounts. It uses trust authentication only inside that isolated fixture. It never reads application credentials. A missing local image causes the test to fail without downloading it.

The test creates stub Supabase roles and Auth rows, reapplies the SQL over an earlier unbound invitation and checks that legacy records survive. It exercises recipient mismatch, confirmation changes, replay, expiry, role changes and room deletion. Two independent PostgreSQL sessions submit different Yjs edits against one version. The test checks that one receives a conflict, simulates a write failure, retries after merging, and rebuilds the final document from the replay log.

A passing run prints three PASS lines and exits with code zero. It does not validate hosted Auth, email delivery, HTTP gateway limits, or production deployment settings.

## Two Next.js processes

In an isolated checkout with a completed production build, run `node scripts/test-hosted.mjs`. The [integration test](../scripts/test-hosted.mjs) starts two independent Next.js processes on temporary loopback ports. A local HTTP fixture emulates the Supabase user lookup and forwards RPC requests to the real PostgreSQL function in the same kind of disposable container used above. This test uses synthetic cookies and never needs real project keys.

The fixture holds the first commit until the second process also submits version zero. The test requires one conflict, a successful retry and matching Yjs state on both clients. It then stops a process after the database commit but before the response reaches the client, stops the other process, and starts a fresh one. Replaying the unacknowledged update must leave the document and replay log unchanged. This tests the application and database together. Supabase's deployed gateway, OAuth and email delivery still require separate verification.
