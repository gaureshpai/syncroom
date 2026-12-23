# Syncroom hosted setup and operations

The site defaults to legacy mode. The editor needs an explicit backend. The existing LAN process uses a separate disposable database. Switching a new process to Supabase does not import SQLite or legacy rooms. Keep its origin and storage separate. The earlier NEXT_PUBLIC settings do not select this backend.

## What was observed

Read-only inspection in Brave confirmed the **PRODUCTION** main branch of Syncroom. The following production details were reported by the operator. The dashboard listed no migrations or backups. The legacy room and Yjs tables were present and three rooms were visible. Two Email-provider rows were visible. An estimated footer cannot establish the total account count. No identities were imported. Confirm email and new signups were on. Google was off and both credential fields were empty. Storage showed “Create a file bucket” with no buckets listed.

Initially only Realtime showed Unhealthy. Database, PostgREST, Auth, Storage and Edge Functions showed Healthy. Both Realtime and overall health returned to Healthy without intervention. The cause is unknown. The editor uses HTTP polling and does not depend on Realtime. An initial Google Cloud search found no matching project. After propagation the operator confirmed the single new Google Cloud project **Syncroom** under **No organization**, selected in Brave. At that point no OAuth settings had changed. No unrelated project was selected. These observations do not establish a safe hosted test target.

Later the operator created the approved client and reported Google Enabled in Supabase, External / Testing with one Google test user. The selected scopes and loopback redirects need a final read-back. No live sign-in was exercised. The Google publishing button remains disabled pending branding. See [production gates](RELEASE.md).

## Production configuration

The owner selected the existing production project after reviewing isolation options. No staging project was created. Production OAuth changes are limited to the approved identity settings. The database installation, object store, sign-in and cutover are separate actions.

| Setting | Approved value |
| --- | --- |
| Google Cloud | Syncroom under No organization, angular-concord-518516-b0 |
| Branding and audience | Syncroom, External, Testing, signed-in account for support, contact and testing |
| Scopes | openid, userinfo.email, userinfo.profile |
| Web client | Syncroom Production Web |
| App origin | http://127.0.0.1:3300 |
| Supabase project | Syncroom main PRODUCTION, iifcgdhxnzbebcphqtqe |
| Google authorized redirect URI | https://iifcgdhxnzbebcphqtqe.supabase.co/auth/v1/callback |
| Supabase additional redirect | http://127.0.0.1:3300/api/auth/callback |
| Existing Supabase Site URL | http://localhost:3000 |

Google redirects to Supabase. Supabase redirects the browser to the app callback. Only the Web client ID and secret belong in the Google provider form in Supabase. Leave nonce validation enabled. Keep email signups and Confirm email enabled. Use the standard confirmation URL template for PKCE email confirmation. Never send a secret in a chat, a redirect or an app bundle.

The server needs these settings for the new hosted backend. These placeholders do not constitute a working production deployment. Use a clean checkout and an authorized isolated target. These example public and server URLs must match after normalization. Set the confirmation flag only after SQL fence verification for the selected launch path. The active LAN process remains on SQLite.

~~~dotenv
SYNCROOM_SITE_MODE=editor
SYNCROOM_BACKEND=supabase
SYNCROOM_CUTOVER=confirmed
NEXT_PUBLIC_SUPABASE_URL=https://iifcgdhxnzbebcphqtqe.supabase.co
NEXT_PUBLIC_SITE_URL=http://127.0.0.1:3300
NEXT_PUBLIC_SUPABASE_PUBLISHABLE_KEY=<project-publishable-key>
SYNCROOM_SITE_URL=http://127.0.0.1:3300
SUPABASE_URL=https://iifcgdhxnzbebcphqtqe.supabase.co
SUPABASE_PUBLISHABLE_KEY=<project-publishable-key>
SYNCROOM_SUPABASE_SECRET_KEY=<server-only-secret>
~~~

Before enabling the new document backend, verify an independent backup and restoration and inspect role grants, RLS and the Data API. The proposed installation uses [standalone-v2.sql](../supabase/standalone-v2.sql), a private syncroom-v2-files bucket with 5 MiB limit and no direct browser grants. Check broad object policies first. No legacy data moves on startup. The [cutover check](../lib/cutover.ts) requires verified write fences and exactly one launch path. Choose [conversion](MIGRATION.md) or the fresh start below. See [database checks](supabase-db.md).

### Fresh start on the shared append database

Existing Auth accounts remain usable. Old rooms, memberships and invites stay outside the new dashboard. Both environments share the freeze and any new hosted data. Use isolated fixtures for development.

1. Stop both environments, old deployments, jobs and direct writers. Preserve drafts and drain requests. Pause cascading Auth changes. Restrict traffic during maintenance. Audit legacy reads separately because triggers block writes only.
2. Install the matching standalone SQL above. Verify only service_role among API roles can execute the RPC and no API role has direct private schema access. Check the bucket is private, empty and limited to 5242880 bytes. Stop on existing v2 data, mapping, marker or fences. Keep the confirmation flag unset.
3. Run [fresh-start.sql](../supabase/fresh-start.sql) once as owner in its own transaction. It takes the exclusive cutover lock, locks six legacy tables, requires ten empty v2 tables, creates a private marker and verifies six statement triggers before commit. No conversion or synthetic mapping occurs. Stop on any error and inspect the outcome before retrying.
4. Verify `select public.syncroom_v2(null, '{"action":"cutover"}'::jsonb);` returns `{"fenced":true}` under Read Committed. Confirm the empty target and retained legacy totals. Only then activate the Production editor configuration. Check /api/health for 200, ok and supabase. Test the empty dashboard, create, save, reload and access denial with approved accounts.
5. On failure block traffic, stop writers and preserve both stores. Never run the mapped rollback against a fresh start. Do not remove triggers or reapply an older installer. Reopening legacy writes requires separate reconciliation and approval.

Local rehearsals use `pnpm test:migration` and, after building, `node scripts/test-hosted.mjs --fresh` with disposable PostgreSQL, fixture Auth and simulated Storage.

With installed dependencies run `pnpm build`, then `pnpm start --hostname 127.0.0.1 --port 3300`. The health endpoint checks configuration, database RPC access and private bucket visibility. It cannot establish that Google consent, email delivery or Storage policies work. Redact URL queries, cookies, headers and bodies from logs. Keep credentials out of public environment variables. Use HTTPS beyond loopback.

## Architecture and limits

The Next server exchanges PKCE codes, keeps tokens in HttpOnly SameSite=Lax cookies and checks the confirmed Auth user. Cookies are Secure on HTTPS. An alias fails before starting sign-in. The SQL function also requires a confirmed current Auth email. Owners share a 24-hour, single-use link tied to a normalized recipient address. The sender can copy the link manually or request delivery when enabled. A wrong account cannot consume it. Hosted password admission allows five attempts per account and room each minute. Password verification precedes the writer lock and the hash is rechecked under lock. This does not prevent distributed guessing. Prefer invitation-only rooms. Password-based admission remains an independent grant for rooms whose owner enabled a password. SQLite retains local unverified accounts and bearer invitations.

The browser submits a Yjs update and state vector. The server reads the current snapshot, merges in a fresh Y.Doc and submits the version, resulting state and update. PostgreSQL locks the room, checks membership again and atomically writes the replay log and state. On conflict the server rereads and recomputes both state and response. Only an incremented version or an explicit matching duplicate acknowledgment succeeds. Unchanged snapshots skip the write. Offline queues are scoped by backend, user, room and tab. Reload needs connectivity for fresh authorization. Do not clear site storage while edits are pending.

Hosted polling waits 1.2 seconds between normal exchanges. The client allows 60 seconds. Auth requests each allow 10 seconds, each database call 15 seconds, with a shared 30-second sync budget across at most eight attempts. Timeout or contention leaves changes queued for retry. Per-poll Auth calls, a locked room read, full snapshot transfer to Next and an unbounded update log limit scale. Test latency, payload limits and costs with the intended provider before launch. Refresh coalescing is per process. The app does not test multi-node refresh rotation with live Auth.

Files are private attachments, separate from Yjs content. Members can list the latest 100 and download. Owners and editors upload up to 5 MiB. Names are sanitized and prefixed by a UUID. The server verifies membership and bucket privacy on every request. Object writes and SQL roles are separate operations. In-flight requests can finish after a role change. Deleting a room leaves its objects retained and inaccessible through the room API. Back up object bytes separately from database metadata. No malware scanning, garbage collection or cross-service atomic restore is included.

See [migration and rollback](MIGRATION.md) and [verification](VERIFICATION.md).

## Validation and rollback

Verify the signed-in test user first, only with separate authorization. A first sign-in can create an Auth row or link the matching verified account. Check logout, token refresh, cancelled Google sign-in and the final app session. Keep destructive, permission and conflict tests in disposable fixtures. No existing account or room should be used for synthetic tests. A second Google test account requires its own approved address. No public release is implied by External / Testing.

To roll back with approval, block new Google logins by disabling the provider, remove only the newly added redirect, restore the previous Site URL if changed and retire only the new OAuth Web client. Preserve the Google project, existing email provider and account records. Disabling Google cannot immediately invalidate every issued access token. Revoke only specifically approved sessions and confirm expiry. Never delete an identity to undo a login. Database migration rollback is separate. See [migration and rollback](MIGRATION.md) and [verification](VERIFICATION.md).

## Recovery and optional invitation delivery

Hosted users choose **Forgot password?** and open the Supabase email in the same browser profile on the canonical origin. Keep the PKCE confirmation link and the existing /api/auth/callback allowlist. The reset cookie lasts at most ten minutes and cannot authorize a room. After changing the password, sign in again. If remote logout cannot be confirmed, review active sessions. Verify SMTP, templates, rate limits and delivery separately before rollout.

Leave invitation email disabled until the sender domain, abuse controls, provider access and data handling have operator approval. The optional server settings are SYNCROOM_INVITE_EMAIL=resend, SYNCROOM_RESEND_API_KEY (sensitive, Production only) and SYNCROOM_RESEND_FROM (verified sender). Require the canonical HTTPS site. Legacy Preview settings are ignored. Apply the reviewed SQL changes in an isolated restore first, including accepted_by, mail_claimed and the invitation_attempts ledger with its delivery flag.

A hosted owner creates a recipient-bound link before requesting a single delivery attempt. PostgreSQL checks ownership and expiry and serializes claims. Issuance and delivery each allow 20 per minute and 100 per hour per sender across rooms. After a timeout, check delivery and share the same link privately if necessary. A claim may have committed even when no message arrived. The original recipient can repeat a successful redemption after a lost response while the grant and link remain valid. Do not log invitation URLs. Disable the opt-in to stop new submissions. Already sent links retain their own expiry and revocation rules.
