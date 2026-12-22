# Legacy mode rollout runbook

These instructions apply to the existing Y.Text workspace. See [release gates](RELEASE.md) for the integrated editor and [migration](MIGRATION.md) before switching.

This runbook describes manual deployment prerequisites. It is not evidence that the hosted database, Auth settings or Realtime policies have already been verified. The release report records the actual checks performed. Do not paste credentials into GitHub, logs or email.

## Release gate and maintenance window

Do not deploy the audited client to production until all eight migrations below and the Auth/Realtime checks are complete. A merge to the Vercel production branch may trigger deployment automatically; inspect the actual Vercel project production branch and Git integration before merging. This repository does not establish the current dashboard setting.

The client now requires a snapshot with a `role` (001), private `room:<id>` broadcast authorization (002), the `yjs_updates` table and `append_room_update` RPC (003), an invitation reservation containing an `id` (004), trusted server-only append authorization (006), and the read-only room append readiness probe (007). Every document save now requires the server-only service-role key and the `/api/rooms/[roomId]/updates` handler; browser RPC writes are intentionally denied. Before unlocking the editor, authenticated `GET /api/rooms/[roomId]/updates` verifies server configuration and calls the service-only `check_room_append(text,uuid)` probe; failed or missing readiness keeps editing locked. Readiness does not append a row and is not a substitute for the real save/reload checks. The handler validates the bearer token with Supabase Auth and validates canonical base64/Yjs before writing on behalf of that verified room member. Missing prerequisites can lock editing or fail persistence/invitations. A green frontend build or mocked browser suite does not establish these prerequisites.

Migration 003 removes old `yjs_documents` insert/update policies. Older clients write snapshots and will no longer durably save. New clients read the retained snapshot as a seed and append immutable deltas. Migration 006 also retires the three-argument direct browser append RPC; earlier audit preview clients must reload the complete release client. This is a coordinated cutover, not a rolling deployment compatible with old editor tabs. Arrange a maintenance window: ask collaborators to stop editing, wait for their old client save acknowledgment, close old tabs, back up, migrate, deploy, and require everyone to reload. Do not allow old and new clients to edit concurrently during the transition; old clients use different Realtime channels as well.

## 1. Back up and rehearse

1. Confirm the Supabase project identifier matches the Vercel production public URL. Record the deployed frontend commit, current Auth redirect settings, Realtime configuration and environment variable names, without recording secrets in this document.
2. Take a restorable Supabase backup/snapshot using the project's supported backup method. If using a database dump, preserve schema, data, grants and policies and follow Supabase's supported restore procedure for managed `auth` and `realtime` schemas. An export of public tables alone is not a full database recovery plan. Confirm restoration in an isolated project before the production change.
3. Rehearse against a staging database with the existing schema and representative non-sensitive document seeds, memberships and invitations. Use separate Auth users and Resend test recipients. Do not point staging clients at production.
4. Check out the reviewed release head and use Node 24 and pnpm 11.25.0:

```bash
pnpm install
pnpm check
pnpm lint
pnpm format:check
pnpm test
pnpm build
pnpm exec playwright install --with-deps chromium
pnpm test:e2e
```

These browser tests use simulated services. Run the real two-user checks in section 5 separately. The migration integration test upgrades the original schema and reapplies the files; it does not inspect your hosted schema drift.

## 2. Apply the database schema

### Single-file setup or upgrade (recommended manual path)

After the backup, staging and maintenance steps above, open `supabase/schema.sql`
from the reviewed release commit, paste the **entire file** into Supabase SQL Editor
and Run. Do not add another transaction wrapper. The file includes `BEGIN`/`COMMIT`,
all database changes through 008, and the PostgREST schema-cache reload. It supports
fresh projects and upgrades from this repository's original schema or migrations
001–008; rerunning it preserves existing rows. It is not an arbitrary schema-diff
engine: custom columns, policies and grants still require inspection below.

If any statement fails, stop. If using a persistent SQL session, issue `ROLLBACK`
before retrying the complete corrected file. A lock timeout means no upgrade was
committed; coordinate maintenance instead of running selected fragments. The final
result reports database schema application only, not working Auth, email or live
collaboration. This manual path does not populate Supabase CLI migration history.

Continue with the inspection queries below and configuration/hosted verification
in sections 3–5. Vercel environment variables and Supabase Auth settings cannot be
configured by this SQL file.

### Alternative: ordered migration files

For an **existing** Syncroom database, use these files from the reviewed release commit, in this exact order:

| Order | File | Change |
| --- | --- | --- |
| 1 | `supabase/migrations/001_room_security.sql` | Validated room RPCs, protected password hashes, role snapshots, bounded changelog and invitation acceptance locking |
| 2 | `supabase/migrations/002_private_realtime.sql` | Membership policies for private room broadcast send and receive |
| 3 | `supabase/migrations/003_append_yjs_updates.sql` | Immutable delta storage and serialized append RPC; old snapshot writes disabled |
| 4 | `supabase/migrations/004_invite_limits.sql` | Invitation reservation IDs and per-sender rate limits |
| 5 | `supabase/migrations/005_preserve_member_history.sql` | Retain document deltas when an author account is deleted |
| 6 | `supabase/migrations/006_trusted_room_updates.sql` | Replace browser append RPC with server-only validated writes and exact retry identity |
| 7 | `supabase/migrations/007_append_readiness.sql` | Read-only server append readiness and member authorization before editor unlock |
| 8 | `supabase/migrations/008_idempotent_invite_acceptance.sql` | Record the original invitee and safely retry accepted invitations without regranting revoked membership |

For a **new empty** project, use the single-file path above. For an existing project, choose either the single-file path or the ordered migrations; do not run both as separate release steps.

In Supabase SQL Editor, review and execute each migration in order and stop on the first error. Alternatively, use `psql` with a direct database connection supplied securely through your environment. From repository root:

```bash
for migration in \
  supabase/migrations/001_room_security.sql \
  supabase/migrations/002_private_realtime.sql \
  supabase/migrations/003_append_yjs_updates.sql \
  supabase/migrations/004_invite_limits.sql \
  supabase/migrations/005_preserve_member_history.sql \
  supabase/migrations/006_trusted_room_updates.sql \
  supabase/migrations/007_append_readiness.sql \
  supabase/migrations/008_idempotent_invite_acceptance.sql
do
  psql "$SYNCROOM_DATABASE_URL" -X -v ON_ERROR_STOP=1 --single-transaction -f "$migration" || exit 1
done
```

`SYNCROOM_DATABASE_URL` is a task-specific shell variable, not a frontend environment variable. Use an administrator connection authorized for these schemas. The files do not insert rows into Supabase's CLI migration history; do not mix this manual procedure with `supabase db push` without reconciling history first. Each file is a separate transaction in the command above, so earlier files remain applied if a later one fails. Remain in maintenance mode, inspect the error and complete the reviewed sequence before deploying. Avoid running partial copied fragments.

Refresh the PostgREST schema cache after the sequence:

```sql
notify pgrst, 'reload schema';
```

Run these inspection queries as an administrator:

```sql
select to_regclass('public.yjs_updates') as delta_table,
       to_regprocedure('public.append_room_update(uuid,text,text,uuid)') as append_rpc,
       to_regprocedure('public.append_room_update(uuid,text,text)') as retired_browser_rpc,
       to_regprocedure('public.check_room_append(text,uuid)') as readiness_rpc;
select relname, relrowsecurity
from pg_class
where oid in ('public.rooms'::regclass, 'public.yjs_documents'::regclass,
              'public.yjs_updates'::regclass);
select schemaname, tablename, policyname, cmd, roles, qual, with_check
from pg_policies
where (schemaname = 'public' and tablename in ('rooms','yjs_documents','yjs_updates'))
   or (schemaname = 'realtime' and tablename = 'messages')
order by schemaname, tablename, policyname;
select has_column_privilege('authenticated','public.rooms','password_hash','SELECT')
       as password_hash_readable,
       has_table_privilege('authenticated','public.yjs_updates','INSERT')
       as direct_delta_insert,
       has_function_privilege('authenticated','public.append_room_update(uuid,text,text,uuid)','EXECUTE')
       as browser_append_allowed,
       has_function_privilege('anon','public.append_room_update(uuid,text,text,uuid)','EXECUTE')
       as anonymous_append_allowed,
       has_function_privilege('service_role','public.append_room_update(uuid,text,text,uuid)','EXECUTE')
       as trusted_append_allowed,
       has_function_privilege('authenticated','public.check_room_append(text,uuid)','EXECUTE')
       as browser_readiness_allowed,
       has_function_privilege('anon','public.check_room_append(text,uuid)','EXECUTE')
       as anonymous_readiness_allowed,
       has_function_privilege('service_role','public.check_room_append(text,uuid)','EXECUTE')
       as trusted_readiness_allowed;
select pg_get_functiondef('public.create_room_invite(text,text)'::regprocedure);
select column_name, is_nullable
from information_schema.columns
where table_schema='public' and table_name='yjs_updates' and column_name='user_id';
select pg_get_constraintdef(oid)
from pg_constraint
where conrelid='public.yjs_updates'::regclass and conname='yjs_updates_user_id_fkey';
```

Expected: delta table/RPC exist; these tables have RLS; snapshot policies include member SELECT but no INSERT/UPDATE; private broadcast SELECT/INSERT policies restrict the topic and membership; password hash read and direct delta insert are false; browser and anonymous append execute are false, trusted append execute is true, retired three-argument RPC is absent; readiness RPC exists with browser/anonymous execute false and trusted execute true; invitation function returns `id` with the reservation and enforces 20/minute and 100/hour; author column is nullable with `ON DELETE SET NULL`. Inspect **all** existing policies: PostgreSQL permissive policies combine with OR, so unrelated broad policies can defeat intended restrictions. These migrations do not remove arbitrary custom policy names.

Do not test member isolation solely through an administrator/service-role connection, which bypasses RLS. Use real authenticated non-member and member clients in staging. No full SQL down migration is provided.

## 3. Configure Auth, Realtime and email

In Supabase Auth:

- Enable the Email provider and **Confirm Email**, and verify a new staging signup must confirm mailbox ownership before signing in. Addressed invitations rely on the authenticated account email; disabling confirmation implicitly confirms addresses without proving ownership. Review existing accounts created while confirmation was disabled before trusting those addresses. See [Supabase general configuration](https://supabase.com/docs/guides/auth/general-configuration).

- Set Site URL to the exact verified production app origin. Repository documentation currently names `https://syncroom-omega.vercel.app`; confirm it against actual deployment metadata before using it.
- Allow the production root redirect and only the development/preview roots you actually use. Magic links, recovery and invite links redirect to `/`; invitation links include `inviteToken`. Test that Auth preserves this query parameter. Preview browser callbacks use the browser origin; the server invitation path uses `VERCEL_URL` in Preview or `NEXT_PUBLIC_SITE_URL` elsewhere.
- Use a narrowly scoped preview redirect policy or explicit preview URLs. Do not use an unrestricted global wildcard. Add `http://localhost:3000/` only when local development is needed.
- Configure and test Supabase Auth email delivery and the appropriate Magic Link and password recovery templates. The repository magic-link template is `supabase/email-template.html`. Resend invitation delivery is separate from ordinary Supabase Auth email delivery.

In Supabase Realtime, confirm the service is enabled, private channel authorization is supported, and migration 002 policies exist on `realtime.messages`. The browser joins private `room:<eight-character-id>` channels authenticated by its session. Broadcast uses Realtime, not a Postgres Changes subscription; adding tables to a publication alone does not authorize private broadcasts. Confirm a member can send/receive, and a signed-out/non-member client cannot. Rejoin after policy changes and test session refresh. Do not loosen policies to get a green UI.

In Vercel, verify these variables for **both Preview and Production**, using the corresponding project in each environment:

| Variable | Requirement |
| --- | --- |
| `NEXT_PUBLIC_SUPABASE_URL` | Required project URL |
| `NEXT_PUBLIC_SUPABASE_PUBLISHABLE_KEY` | Required browser key; `NEXT_PUBLIC_SUPABASE_ANON_KEY` is a supported legacy fallback |
| `NEXT_PUBLIC_SITE_URL` | Exact production origin; server email redirects use it outside Preview |
| `SUPABASE_SERVICE_ROLE_KEY` | Server-only; required for editor readiness, every document save, invitation Auth link generation and database readiness probing |
| `RESEND_API_KEY` | Server-only; required for email invitations |
| `RESEND_FROM_EMAIL` | Verified Resend sender, e.g. `Syncroom <invites@your-verified-domain.com>` |

Public keys are not service-role credentials. Never add a `NEXT_PUBLIC_` prefix to the service-role or Resend key. Verify the sender domain in Resend and send a staging invitation to an authorized test mailbox. Without all invitation variables, `/api/invites/email` intentionally returns 503. An ambiguous provider timeout retains the invitation; check receipt before manually retrying to avoid duplicate messages. For deterministically rejected delivery or failed link generation, the handler attempts to expire the invitation while retaining its row. It retries once and confirms the returned reservation ID and expiry before reporting normal cleanup. If expiry cannot be confirmed after both attempts, the response warns that the invitation may remain valid; contact the room owner before retrying. Failed attempts remain in the table and count toward the 20/minute and 100/hour limits. Do not delete those rows to unblock retries. This uses the existing migration 004 schema and requires no additional migration.

Public environment values are embedded in the frontend build; redeploy after changing them. Verify Vercel uses the repository root, Node 24 and the pinned pnpm lockfile. Do not edit production configuration as part of this runbook automatically.

## 4. Deploy the complete reviewed stack

After staging passes and production prerequisites are confirmed, merge the audit stack in dependency order using permitted repository merge operations and required checks. Historical intermediate branches may be broken even when corrected successors pass; do not force merge a known failing required check. Keep the deployment cutover coordinated so intermediate clients are not exposed to users. Confirm the complete final tree and final master Actions run before reopening editing. If the necessary gates or deployment coordination cannot be established, leave the stack unmerged and document the missing evidence.

When production readiness is not yet verified, the reviewed follow-up stack can instead be consolidated into predecessor audit branches, from the highest-numbered PR down toward PR #1, preserving each current base. This keeps the final production promotion separate: leave PR #1 targeting `master` open until migrations and cutover are confirmed. Such branch merges still require current checks and review gates; this document does not claim that they have occurred.

Deploy the final reviewed frontend commit. Keep maintenance active until the actual production validation below passes. Save the commit and Vercel deployment URL in the release report. Vercel deployment success means the build deployed, not that private Realtime or data persistence works.

## 5. Verify the actual deployment

```bash
curl --fail-with-body 'https://YOUR_VERIFIED_APP_DOMAIN/api/health'
```

With a service-role key, expected health is HTTP 200 with `status: ready` and `persistence: supabase-postgres`; this probes table access only. Without that key, `configured` and `persistence: unverified` only establish Auth reachability. Every response keeps `transport: unverified`. Do not interpret either as an end-to-end collaboration check. Separately verify an authenticated member readiness GET succeeds without creating a delta row; a signed-out or outsider request fails. Missing server credentials, readiness migration or append permission must keep the editor locked and show a recoverable error.

Use two disposable authorized Auth accounts on the actual deployment:

1. Open mobile and desktop widths. Check sign-in and recovery screens, keyboard form submission, visible validation and readable controls without horizontal overflow.
2. Sign in through a real magic link. Create a room, record its credentials securely and join from a second isolated browser account. Wrong passwords and non-member access must fail.
3. Enter different text concurrently, including Unicode, from both browsers. Confirm convergence, acknowledged save, close both sessions, then reopen and confirm both edits persist. Inspect staging/production delta rows without modifying user documents.
4. Rename twice rapidly and reload. Confirm the final title in the UI and snapshot agrees. Switch rooms and identities; confirm no prior room content is displayed for the next identity.
5. Disconnect/reconnect one browser, then confirm missed edits are recovered. In staging only, simulate failed reads/writes: save errors must remain visible; signout must not discard pending writes; successful retry restores normal interaction.
6. Send a real invitation, accept with the addressed account, confirm membership, and check wrong-account and expired tokens are rejected; retrying an accepted token returns only the original invitee’s existing membership without creating another event. Verify password recovery completion followed by reload does not reopen the recovery form.
7. Confirm the retired plain-text room routes return 410 and do not change data. Confirm direct browser append RPC and table INSERT fail even for members; malformed Yjs, unauthenticated server appends, outsiders and mismatched update UUID retries must fail without durable rows. Confirm unauthenticated invitation requests fail and no secret values appear in browser bundles or responses.
8. Record actual passing/failing steps, browser versions, domain and commit. If test credentials are unavailable, report authenticated checks as blocked, not passed. Do not use mocked CI results as proof of hosted behavior.

## Optional WebSocket server

The current frontend uses Supabase Realtime and does not require the optional `sync-server`. Do not deploy it to complete this rollout. If intentionally hosting it separately, `render.yaml` specifies root workspace install/start commands. Configure a base64url `SYNCROOM_WS_TOKEN` of at least 32 characters, comma-separated exact `SYNCROOM_WS_ORIGINS`, `HOST=0.0.0.0` for a managed host, host-assigned `PORT`, TLS termination and persistent storage at `YPERSISTENCE`. Default bind is loopback. Never embed this shared secret in the public frontend. Connections use subprotocols `["syncroom", token]` and paths `/abcdefgh`; query-string credentials are rejected. The shared secret is not per-user/per-room authorization. Free ephemeral disks do not provide durable LevelDB storage; `/health` is liveness only.

## Rollback and operations

The editor accepts documents up to 256 KiB of UTF-8 text. Oversized input and
formatting changes are rejected before mutating the shared document; the previous
text stays available and a smaller edit can be saved. This leaves room under the
2 MiB encoded database update limit for ordinary edits. This is not a general
compaction or unlimited offline batching mechanism. Persistence caps each encoded
append at 2 MiB, drains bounded queued batches, and partitions aggregate updates
by client where necessary. Saved is reported only after all accepted state is
acknowledged, including dependency partitions.
Stored ranges are tracked separately from contiguous state vectors, so unrelated
edits do not reappend already durable clients with missing predecessors.
Large deletion data is stored separately from client shards. Already stored
deletion intervals are subtracted from both new-content and new-deletion batches,
including partially overlapping ranges.
A single client's indivisible history or a deletion set above this limit still
requires a reviewed compaction
procedure; no compaction tool is supplied. Such a payload is not sent repeatedly
as an oversized RPC. Accumulated CRDT history still needs operational monitoring.

If pre-deployment migration checks fail, retain maintenance mode and do not deploy the new client. Restore the tested backup only through the reviewed recovery procedure, accounting for any writes after the backup.

If the new frontend fails after users have appended deltas, rolling back to the old snapshot-only frontend is unsafe: it neither understands the delta log nor has snapshot write policies. Do not simply re-enable old writes, restore the browser append RPC or drop `yjs_updates`. Removing migration 007 keeps the new editor locked; do not bypass its readiness gate. Rolling back migration 006 reopens the malformed-update attack and older audit clients cannot save against the server-only contract. Preserve all snapshot seeds and delta rows, stop editing, and prefer a compatible forward fix. Reconstruct a consistent snapshot from the seed plus every delta with a reviewed Yjs tool in staging before considering any old-client rollback. There is no supplied automated down migration or snapshot conversion tool. A backup restore can lose post-backup edits and must be an explicit recovery decision.

Migration 005 preserves delta authorship history when an ordinary member account is deleted by setting `yjs_updates.user_id` to null. It does not change the existing `rooms.created_by` foreign key: deleting the room creator account still cascades deletion of that room, its snapshot, delta history, memberships and invitations. Back up and review owned rooms before deleting a creator account; the author-history change does not provide room retention.

Monitor health failures, Auth redirects, Realtime authorization, rejected append RPCs, invitation rate limits/delivery and database growth. The append log currently has no retention/compaction job; do not delete arbitrary deltas because later document reconstruction may depend on them.

Migration 008 leaves `accepted_by` null for historical accepted invitations rather
guessing the accepting identity from a current email address. Those old tokens
remain unusable; existing membership grants are preserved. Newly accepted tokens
can retry only for the recorded user while unexpired and still a member. Retries
do not update acceptance timestamps or insert another join event. Removing a
membership is not undone by a retry, and another account with the same email
cannot reuse the token. Apply this migration before relying on ambiguous-response
or reload recovery.

