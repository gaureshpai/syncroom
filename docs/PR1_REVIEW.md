# PR #1 code walkthrough and follow-up review

Reviewed release tree: `ae02075798ee69682f8418818052cf7452cb0751`
(`audit/01-retire-legacy-api`). The checkout started at master
`f134f57af4828cdc5e386c60bbf017767f86e953`; local branch `work` was
fast-forwarded to the consolidated PR #1 tree. Earlier audit branches contain
superseded implementations and some were consolidated with rewritten history;
merging them all again would not establish that their old defects are resolved.
The stack history and previous review findings are documented in `AUDIT.md`.

## Code flow

| Area | Entry points and responsibilities | Review focus |
| --- | --- | --- |
| Rendering | `app/page.tsx` → `features/rooms/room-app.tsx` | Auth/loading/recovery gates; selected room and query cache scoped by user identity |
| Auth | `features/auth/session.ts`, `use-auth-session.ts`, `auth-screen.tsx` | StrictMode callback deduplication, URL scrubbing, stale session responses, recovery completion |
| Room access | `features/rooms/api.ts`, `invitation.ts`, `room-lobby.tsx` | Validated RPC results, cancellation, one-time invitation acceptance, create/join credentials |
| Editor | `features/workspace/workspace.tsx`, `use-collaborative-room.ts`, `lib/yjs-room.ts` | Unicode edits, size bounds, authoritative title metadata, acknowledged save and business-operation drains |
| Collaboration | `lib/room-realtime.ts`, `room-persistence.ts` | Private channels, immutable bounded deltas, dependency preservation, idempotent retries, missed-update polling |
| Write boundary | `lib/room-update-handler.ts`, `room-update-api.ts` | Verified bearer identity, bounded canonical base64/Yjs framing, server-only append and read-only readiness |
| Invitations | `features/invites/server.ts`, `client.ts` | Caller-scoped reservations, rate limits, HTML escaping, ambiguous delivery and confirmed expiry |
| Database | `supabase/schema.sql`, migrations 001–007 | Member authorization, protected hashes, immutable history, service-only append/readiness grants |
| Operations | `lib/health.ts`, `sync-server/access.mjs`, CI | Bounded probes, controlled errors, origin/token gates, frozen installs and regression coverage |

## Confirmed defects corrected in this follow-up

1. **Accepted invitation could become unretryable after a transient read error.**
   `acceptInvitation` previously cached acceptance and snapshot retrieval as one
   promise and discarded both on any rejection. If membership was granted but
   snapshot retrieval failed, a same-document retry called the one-time acceptance
   RPC again with an already consumed token. Preserve the successful grant and
   retry only the snapshot; failed grants still retry and cached results remain
   scoped to user and token. Unit tests cover concurrent retries and user isolation;
   a rendered test signs out/in without reloading after a failed snapshot.
2. **Rejected/incomplete auth callbacks were silently ignored.** Missing one of
   the fragment credentials returned without scrubbing the remaining credential;
   provider error callbacks did not surface an error. Reject these callbacks with
   a controlled, actionable message, scrub callback fields and preserve the
   invitation parameter. Tests cover partial/empty tokens, provider errors,
   credential removal and subsequent sign-in recovery.

The invitation grant cache is in-memory. It does not persist across a page reload;
these tests establish recovery within the same document, not a durable offline
invitation recovery store.

## Verification and external limits

The original combined tree passed 93 executable tests and 20 smoke contracts,
TypeScript, lint and formatting locally. The follow-up passes **96 executable
tests, 0 failures/skips**, all **20 smoke contracts**, TypeScript, lint and
formatting. The production build and **44 existing browser scenarios** passed;
a subsequent focused run passed all three invitation recovery scenarios,
including both new regressions (**46 distinct browser scenarios verified**).
Browser tests use the production build with installed system
Chromium 154; Auth/database/Realtime/email services are simulated. Hosted
Supabase readiness and real two-user collaboration remain separate checks.

Live GitHub API requests returned Forbidden, so current review threads, check
runs, PR state and merge gates were not readable. Git branch/PR refs were readable.
Historical CI/review evidence in `AUDIT.md` is not a current-head check result.
The environment draft adds `api.github.com` to the custom network allowlist;
the user must save that setting before runtime access can be retried. GitHub API
authentication may also need investigation after connectivity is restored.

This work does not apply hosted migrations, send real email, or promote PR #1
into master. Deployment prerequisites and coordinated migration/client cutover
remain in `ROLLOUT.md`. No claim is made that every possible defect is eliminated.
