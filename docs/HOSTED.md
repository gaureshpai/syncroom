# Hosted editor setup

The hosted editor uses Supabase Auth, Postgres and private Storage. The server synchronizes documents over HTTP. Starting the server does not import legacy rooms or local SQLite accounts.

## Production configuration

Use an isolated project for rehearsal. Treat any environment sharing a production database as production. Keep project identifiers, account inventories, deployment logs and credentials in private operational records.

1. Choose one canonical HTTPS origin. The live site uses `https://syncroom.gauresh.dev`. Replace it with your own origin if you host a copy. Use the same origin for the public and server site URLs and the Supabase Auth Site URL. Allow the exact app callback, for example `https://syncroom.gauresh.dev/api/auth/callback`. Allow loopback callbacks only for approved local testing.
2. For Google sign-in, configure a Web client with the app origin and the exact callback from the Supabase provider settings, typically `https://your-project.supabase.co/auth/v1/callback`. Request only openid, email and profile. Restrict testing to authorized accounts. Review [branding and audience](RELEASE.md#google-branding-and-audience) before expanding access.
3. Enter the Google client ID and secret in the Supabase provider settings. Keep nonce validation and email confirmation enabled. Use the standard confirmation URL template for PKCE email confirmation.
4. Replace the example values below in the deployment environment. Keep server keys private. Public and server project URLs must match. Leave SYNCROOM_CUTOVER unset until the selected launch path and SQL fence have been verified.

~~~dotenv
SYNCROOM_SITE_MODE=editor
SYNCROOM_BACKEND=supabase
SYNCROOM_CUTOVER=confirmed
NEXT_PUBLIC_SUPABASE_URL=https://your-project.supabase.co
NEXT_PUBLIC_SITE_URL=https://syncroom.gauresh.dev
NEXT_PUBLIC_SUPABASE_PUBLISHABLE_KEY=<project-publishable-key>
SYNCROOM_SITE_URL=https://syncroom.gauresh.dev
SUPABASE_URL=https://your-project.supabase.co
SUPABASE_PUBLISHABLE_KEY=<project-publishable-key>
SYNCROOM_SUPABASE_SECRET_KEY=<server-only-secret>
~~~

Before enabling the new document backend, verify an independent backup and restoration and inspect role grants, RLS and the Data API. The hosted editor requires [standalone-v2.sql](../supabase/standalone-v2.sql), a private syncroom-v2-files bucket with 5 MiB limit and no direct browser grants. Check broad object policies first. No legacy data moves on startup. The [cutover check](../lib/cutover.ts) requires verified write fences and exactly one launch path. Choose [conversion](MIGRATION.md) or the fresh start below. See [database checks](supabase-db.md).

### Optional live sync SQL

Run [live-sync-v2.sql](../supabase/live-sync-v2.sql) once in the SQL editor as postgres, after standalone-v2.sql. It adds to the hosted schema, replaces no existing function and is safe to reapply. Try it on an isolated copy first. Deploying the app before or after it is safe.

### Optional live updates

With the SQL above installed, set SYNCROOM_REALTIME_SIGNING_KEY (server only, sensitive) to deliver changes through Supabase Realtime. Use a private signing key that the project trusts, as a JWK with its kid, or the project's shared JWT secret. Prefer a separate imported key, since the shared secret can sign any role. Redeploy after setting it. Remove it to return to polling.

Edits still go through the server route. After each save the database announces the new version number on the room's private topic, and listening tabs then read the change through the server, which checks access again. Announcements never contain document text, names or user IDs. A tab gets a token for that one topic, valid for five minutes, and never sees the sign-in token. Removing a member changes the room's topic, so a connection they keep open receives nothing further. A listening tab still checks every 8 seconds. If the channel cannot open or drops, it returns to checking every 1.2 seconds and tries the channel again later.

Supabase counts one message per announcement and one per listener. Saves, arrivals, cursor moves without typing and role changes are announced. Watch the project's message and connection quota.

### Fresh start on the shared append database

Existing Auth accounts remain usable. Old rooms, memberships and invites stay outside the new dashboard. Every deployment sharing the database is affected by the freeze and subsequent writes. Use isolated fixtures for development.

1. Stop all connected environments, old deployments, jobs and direct writers. Preserve drafts and drain requests. Pause cascading Auth changes. Restrict traffic during maintenance. Audit legacy reads separately because triggers block writes only.
2. Install the matching standalone SQL above. Verify only service_role among API roles can execute the RPC and no API role has direct private schema access. Check the bucket is private, empty and limited to 5242880 bytes. Stop on existing v2 data, mapping, marker or fences. Keep the confirmation flag unset.
3. Run [fresh-start.sql](../supabase/fresh-start.sql) once as owner in its own transaction. It takes the exclusive cutover lock, locks six legacy tables, requires ten empty v2 tables, creates a private marker and verifies six statement triggers before commit. No conversion or synthetic mapping occurs. Stop on any error and inspect the outcome before retrying.
4. Verify `select public.syncroom_v2(null, '{"action":"cutover"}'::jsonb);` returns `{"fenced":true}` under Read Committed. Confirm the empty target and retained legacy totals. Only then activate the Production editor configuration. Check /api/health for 200, ok and supabase. Test the empty dashboard, create, save, reload and access denial with approved accounts.
5. On failure block traffic, stop writers and preserve both stores. Never run the mapped rollback against a fresh start. Do not remove triggers or reapply an older installer. Reopening legacy writes requires separate reconciliation and approval.

Local rehearsals use `pnpm test:migration` and, after building, `node scripts/test-hosted.mjs --fresh` with disposable PostgreSQL, fixture Auth and simulated Storage.

For a local rehearsal, set both site URLs to http://127.0.0.1:3300 and allow its exact callback on the isolated project. With installed dependencies run `pnpm build`, then `pnpm start --hostname 127.0.0.1 --port 3300`. The health endpoint checks configuration, database RPC access and private bucket visibility. It cannot establish that Google consent, email delivery or Storage policies work. Redact URL queries, cookies, headers and bodies from logs. Keep credentials out of public environment variables. Use HTTPS beyond loopback.

On Vercel production builds, the homepage checks the current browser origin for queued drafts before switching hosts. If it finds a queue or cannot inspect storage, it keeps the tab open with recovery instructions. Other pages redirect to the same path on NEXT_PUBLIC_SITE_URL. The rule is fixed at build time, so redeploy after changing the address. API routes do not redirect. Edits left unsent in a browser under an old address stay in that browser's storage for the old address and do not move.

## Privacy, terms and about pages

On Vercel these pages return not found, and the sign-in page leaves out their links, until the operator states five facts. Read the text in [privacy](../app/privacy/page.tsx) and [terms](../app/terms/page.tsx) first, since setting these publishes it as yours.

| Setting | What to state |
| --- | --- |
| SYNCROOM_OPERATOR_NAME | The person or organization that runs the site. |
| SYNCROOM_OPERATOR_CONTACT | An email address or https page for questions about data. |
| SYNCROOM_OPERATOR_HOSTING | Which providers and regions hold the data. |
| SYNCROOM_OPERATOR_RETENTION | How long accounts, documents, history and backups are kept. |
| SYNCROOM_OPERATOR_DELETION | How someone asks for deletion, and what happens to backups. |

If any is missing, or the contact is neither an address nor an https page, all three pages stay hidden.

## Architecture and limits

The Next server exchanges PKCE codes, keeps tokens in HttpOnly SameSite=Lax cookies and checks the confirmed Auth user. Cookies are Secure on HTTPS. Every response refuses to be framed by another site and keeps addresses, including invitation links, out of cross-site referrers. The [content policy](../next.config.mjs) does not restrict scripts yet. An alias fails before starting sign-in. The SQL function also requires a confirmed current Auth email. Owners share a 24-hour, single-use link tied to a normalized recipient address. The sender can copy the link manually or request delivery when enabled. A wrong account cannot consume it. Hosted password admission allows five attempts per account and room each minute. Password verification precedes the writer lock and the hash is rechecked under lock. This does not prevent distributed guessing. Prefer invitation-only rooms. Password-based admission remains an independent grant for rooms whose owner enabled a password. SQLite retains local unverified accounts and bearer invitations.

The browser submits a Yjs update and state vector. The server reads the current snapshot, merges in a fresh Y.Doc and submits the version, resulting state and update. PostgreSQL locks the room, checks membership again and atomically writes the replay log and state. On conflict the server rereads and recomputes both state and response. Only an incremented version or an explicit matching duplicate acknowledgment succeeds. Unchanged snapshots skip the write. Offline queues are scoped by backend, user, room and tab. Reload needs connectivity for fresh authorization. Do not clear site storage while edits are pending.

Hosted polling waits 1.2 seconds between normal exchanges and 3 seconds after four quiet exchanges. A connected Realtime listener checks in every 8 seconds. With the updated optional SQL, concurrent polls use shared row locks. Membership changes and commits still take exclusive locks. With [live-sync-v2.sql](../supabase/live-sync-v2.sql) installed, a poll names the version its tab already holds and the database leaves the document out when nothing changed. Every tab still reads the whole document once every five minutes. Without that file the app falls back to full reads and looks for it again each minute. The client allows 60 seconds. Auth requests each allow 10 seconds, each database call 15 seconds, with a shared 30-second sync budget across at most eight attempts. Timeout or contention leaves changes queued for retry. A server instance reuses documents over 500 KB from memory for up to a minute, so with that file installed it does not read them back after each change. The database still checks access and the version every time. Per-poll Auth calls, a locked room read, full snapshot transfer to Next on each write and an unbounded update log limit scale. Test latency, payload limits and costs with the intended provider before launch. Refresh coalescing is per process. The app does not test multi-node refresh rotation with live Auth.

Files are private attachments, separate from Yjs content. Members can page through files 100 at a time and download them. Upload limits are 4 MB on Vercel and 5 MiB elsewhere. The file list advertises the active server limit. Pictures inside documents use the same bucket and count toward its storage. They are not listed as attachments. Names are sanitized and prefixed by a UUID. The server verifies membership and bucket privacy on every request. Object writes and SQL roles are separate operations. In-flight requests can finish after a role change. Deleting a room leaves its objects retained and inaccessible through the room API. Back up object bytes separately from database metadata. The [restore verifier](RECOVERY.md) flags orphaned objects for private review. No automatic deletion, malware scanning or cross-service atomic restore is included.

See [migration and rollback](MIGRATION.md) and [verification](VERIFICATION.md).

## Validation and rollback

Verify the signed-in test user first, only with separate authorization. A first sign-in can create an Auth row or link the matching verified account. Check logout, token refresh, cancelled Google sign-in and the final app session. Keep destructive, permission and conflict tests in disposable fixtures. No existing account or room should be used for synthetic tests. A second Google test account requires its own approved address. No public release is implied by External / Testing.

To roll back with approval, block new Google logins by disabling the provider, remove only the newly added redirect, restore the previous Site URL if changed and retire only the new OAuth Web client. Preserve the Google project, existing email provider and account records. Disabling Google cannot immediately invalidate every issued access token. Revoke only specifically approved sessions and confirm expiry. Never delete an identity to undo a login. Database migration rollback is separate. See [migration and rollback](MIGRATION.md) and [verification](VERIFICATION.md).

## Recovery and optional invitation delivery

Hosted users choose **Forgot password?** and open the Supabase email in the same browser profile on the canonical origin. Keep the PKCE confirmation link and the existing /api/auth/callback allowlist. The reset cookie lasts at most ten minutes and cannot authorize a room. After changing the password, sign in again. If remote logout cannot be confirmed, review active sessions. Verify SMTP, templates, rate limits and delivery separately before rollout.

Leave invitation email disabled until the sender domain, abuse controls, provider access and data handling have operator approval. The optional server settings are SYNCROOM_INVITE_EMAIL=resend, SYNCROOM_RESEND_API_KEY (sensitive, Production only) and SYNCROOM_RESEND_FROM (verified sender). Require the canonical HTTPS site. Legacy Preview settings are ignored. Apply the reviewed SQL changes in an isolated restore first, including accepted_by, mail_claimed and the invitation_attempts ledger with its delivery flag.

A hosted owner creates a recipient-bound link before requesting a single delivery attempt. PostgreSQL checks ownership and expiry and serializes claims. Issuance and delivery each allow 20 per minute and 100 per hour per sender across rooms. After a timeout, check delivery and share the same link privately if necessary. A claim may have committed even when no message arrived. The original recipient can repeat a successful redemption after a lost response while the grant and link remain valid. Do not log invitation URLs. Disable the opt-in to stop new submissions. Already sent links retain their own expiry and revocation rules.
