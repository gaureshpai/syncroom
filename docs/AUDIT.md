# Syncroom audit and verification

Audited target: `master` at `f134f57af4828cdc5e386c60bbf017767f86e953`.
Execution: cloud workspace, independent of the user's laptop. Audit PRs were
consolidated into predecessor audit branches; no release was merged into master.
Auto-merge was not enabled, and no hosted production settings or SQL migrations
were applied. Test email delivery uses mocks only. The sections below retain
historical verification snapshots; the latest code verification is recorded here
and in the release report on PR 1.

## Dependency and review order

The original PRs formed a linear stack; later review fixes were stacked on the
affected predecessor. Consolidate checked branches into their existing audit
bases, then 4 → 3 → 2 into 1. Keep PR 1 targeting master open until the hosted
release prerequisites are verified. Do not retarget intermediate clients to master
or deploy them separately. Deploy all migrations 001–008 with the complete client;
older snapshot writers and direct-browser append clients must reload during the
coordinated cutover described in [ROLLOUT.md](ROLLOUT.md).

| PR | Scope |
| --- | --- |
| [1](https://github.com/gaureshpai/syncroom/pull/1) | Retire unauthenticated service-role document API |
| [2](https://github.com/gaureshpai/syncroom/pull/2) | SQL credential, privilege, snapshot and event corrections |
| [3](https://github.com/gaureshpai/syncroom/pull/3) | Private Realtime channels and membership policies |
| [4](https://github.com/gaureshpai/syncroom/pull/4) | Immutable Yjs persistence, retries and acknowledgements |
| [5](https://github.com/gaureshpai/syncroom/pull/5) | Auth, room and workspace module boundaries |
| [6](https://github.com/gaureshpai/syncroom/pull/6) | Validated RPC abstraction and React Query snapshots |
| [7](https://github.com/gaureshpai/syncroom/pull/7) | Auth callbacks, recovery and preview origins |
| [8](https://github.com/gaureshpai/syncroom/pull/8) | Bounded and rate-limited invitation delivery |
| [9](https://github.com/gaureshpai/syncroom/pull/9) | Bounded and accurately classified readiness probes |
| [10](https://github.com/gaureshpai/syncroom/pull/10) | Editor lifecycle, Unicode edits, history retention |
| [11](https://github.com/gaureshpai/syncroom/pull/11) | Optional server access controls and pnpm workspace |
| [12](https://github.com/gaureshpai/syncroom/pull/12) | Reproducible CI, browser and migration regressions |
| [13](https://github.com/gaureshpai/syncroom/pull/13) | Codex review corrections and complete lockfile |
| [14](https://github.com/gaureshpai/syncroom/pull/14) | Latest rename ordering and browser mock corrections |

## Verified locally before PR 12

- Frozen workspace installation passed. Existing dependency versions are pinned;
  no runtime version upgrade is intended by the pinning change.
- `pnpm check`, `pnpm lint`, `pnpm format:check`, and `pnpm build` passed.
- `pnpm test`: **33 passed, 0 failed, 0 skipped**. These include executable
  PostgreSQL/pgcrypto/RLS tests, immutable CRDT persistence and convergence,
  auth callbacks, mocked invitation delivery, readiness, and real HTTP/WebSocket
  requests to the optional server.
- All five migrations successfully upgraded a fixture of the original schema,
  preserved existing room data, and were reapplied successfully.
- Four Playwright browser regressions are defined and discovered. They cover
  signed-out/API behavior, create/edit/save and invitation errors, wrong-password
  retries, and two browser sessions using the actual Yjs provider. Auth, database
  and Realtime services are simulated; these are not hosted Supabase tests.
- Local Chromium installation failed: the download returned an invalid archive.
  Therefore local browser assertions have **not** passed. CI installs Chromium
  separately; its actual result must be checked rather than inferred.

## Remote evidence snapshot

At the first full check inspection, GitHub Actions reported successful runs for
PRs 1–10; PR 11 was in progress. Vercel commit statuses reported success for
PRs 1–11. A deployment success does not establish that hosted Supabase migrations,
private channel policies, password recovery allow-lists, or email credentials
are configured correctly. Subsequent review corrections and final check results
are recorded in the follow-up review PR.

## Remaining operational limits

- Review and apply **all migrations 001–008**, in order, to an isolated Supabase
  staging project first. Migration 006 is mandatory: it removes the old browser
  append RPC and creates the service-only four-argument append called by the
  authenticated server handler. Migration 007 adds the service-only read-only readiness probe, which must succeed
  before the editor unlocks. Every save also requires server-only
  `SUPABASE_SERVICE_ROLE_KEY`. Hosted schema/Realtime behavior must be verified
  with actual authenticated sessions; mocked browser tests do not establish this.
- Configure Auth redirect allow-lists for actual preview origins. No Auth or
  Vercel configuration was modified by this audit.
- Immutable delta history needs a reviewed compaction/retention strategy.
  Bootstrap is paged, but long-lived rooms continue accumulating updates.
- Abrupt browser termination before acknowledgement can lose pending edits;
  there is no persistent offline write queue.
- Invitation provider transport failures can have ambiguous delivery outcomes;
  the Codex review follow-up addresses reservation handling for this case.
- The optional server's shared-secret gate is for private hosting; it does not
  replace per-user/per-room JWT authorization, TLS termination or a durable volume.
- The installed optional server brings deprecated transitive LevelDB dependencies.
  Replacing that upstream server is a separate compatibility/migration task.

## Codex review follow-up (PR 13)

PR 13 is stacked on PR 12 and fixes the twelve inline Codex findings found on
PRs 1, 4, 6, 7, 8, 9, 10 and 11. It restores the twenty static smoke contracts
inside `pnpm test`, coalesces initial persistence loading, marks replay as remote,
recovers read failures while retaining write failures until acknowledgement,
clears successful rename errors, consumes recovery URL markers, retains invitations
on ambiguous delivery, normalizes health credentials and probe classification,
and corrects Render workspace scope and browser-safe WebSocket secrets.

Local verification: twenty static smoke contracts and **39 executable tests pass**;
typecheck, lint and production build pass. Five Playwright scenarios are defined,
including failed-then-successful rename recovery; browser assertions remain blocked
locally by the unavailable Chromium executable. They must not be described as passed.
A separate clean workspace installation with the complete local lockfile passed.

Actual PR 12 run [37973889259](https://github.com/gaureshpai/syncroom/actions/runs/37973889259)
failed in both jobs at dependency installation: published lockfile package records
were incomplete. PR 13 republishes the complete lockfile. Vercel also reported failure;
private deployment logs were not available through the GitHub connection.
GitGuardian flagged the synthetic JWT header in the browser fixture, which is not
an actual credential; PR 13 generates that header instead of storing a literal.
No scanner settings or production configuration were changed.

Review resolution links refer to fixes in the successor PR. The earlier branch
heads retain their original content until the stack lands; resolving a thread does
not mean its original PR independently contains the correction.

## Review loop: PR 14

A subsequent pass found two new findings on PR 12 (complete lockfile, fixed in
PR 13, and explicit CORS preflight handling) and an out-of-order rename response
finding on PR 13. PR 14 adds explicit OPTIONS/header handling, guards rename
success and failure by request version, and adds a deliberately delayed older
response regression. Browser alert locators now target application paragraphs
instead of also matching Next.js's route announcer.

Actual [PR 13 Actions run 37974387115](https://github.com/gaureshpai/syncroom/actions/runs/37974387115):
verify job passed every step, including frozen installation, 39 regressions and
production build. Chromium installation passed in CI. Browser results: **3 passed,
2 failed**, both at ambiguous alert locators. Vercel preview reported success.
These are observed results, not inferred from the local environment.

## Additional regression and rollout preparation

The next follow-up adds three executable persistence regressions for ambiguous
append acknowledgements, edits arriving during an active flush, and failed
hydration retries. Local `pnpm test` now passes **42 executable tests** and twenty
static smoke contracts. Seven new Playwright UI cases bring discovery to thirteen;
they cover recovery reloads, pending/failed-save signout, durable fresh-browser
hydration, mobile keyboard/formatting/layout, invitation retries and identity
isolation. Chromium downloads still fail locally with invalid archives; the new
browser assertions require actual CI verification before merge.

See [ROLLOUT.md](ROLLOUT.md) for exact SQL order, inspection queries, configuration,
cutover and rollback. Production promotion is gated on hosted migration readiness;
non-production consolidation into predecessor branches keeps the final master
release separate. Do not infer hosted authenticated success from simulated tests.

## Latest code verification: trusted append boundary

PR 31 corrected malformed immutable update insertion and PostgREST error mapping.
Its checked head `d8c678e223f2a61fe8248a053f0cf6a2205ed6e1` passed
[Actions 38119128910](https://github.com/gaureshpai/syncroom/actions/runs/38119128910):
**80 executable tests, 0 failures/skips**, **20 smoke contracts**, and **23 browser
scenarios**, plus typecheck, lint, formatting, frozen install and production build.
GitGuardian, Vercel build and completed current-head Codex review passed.
The consolidated PR 4 code head `2a03fd044e7129da3440a9932d89019afb17c1f6`
also passed those checks in
[Actions 38119312330](https://github.com/gaureshpai/syncroom/actions/runs/38119312330).
Documentation corrections require fresh current-head checks before consolidation.

All seven migrations were exercised against the original-schema fixture and reapplied
locally. Unit/integration tests use actual Yjs and PGlite; browser scenarios run the
real trusted handler with simulated Auth/database services. The handler validates
canonical base64 and complete Yjs framing/application, not benign edit semantics
or compatibility against every possible existing room history. Local Chromium
installation remains blocked, so only actual CI browser results are counted.

Read-only hosted inspection found the delta table and both append signatures absent
and zero private Realtime policies. Preview/Production environment readiness and
authenticated hosted collaboration remain blockers. No production deployment or
post-promotion master CI is claimed. Follow [ROLLOUT.md](ROLLOUT.md) for backup,
staging, all seven SQL files, Auth/email/private Realtime, environment configuration,
coordinated cutover, real two-user validation and rollback limitations.

## Append-readiness review correction

A later PR 3 review found successful public-key reads could enable editing while
the server append path was unavailable. The client now requires an authenticated
read-only append-capability check after hydration and during polls. Missing server
credentials, missing migration/RPC, revoked append execution or lost membership
keep editing disabled; recovery requires a successful new probe. Migration 007
provides this probe without inserting document rows. YJS_SETUP.md now includes
the mandatory server key. Local verification after this correction passes
**88 executable tests, 0 failures/skips**, and **20 smoke contracts**; a new
rendered readiness/recovery/save/reload scenario passed with all 24 browser cases
in [Actions 38141939649](https://github.com/gaureshpai/syncroom/actions/runs/38141939649).
Earlier 80/23 CI snapshots remain historical.

## Shared title runtime validation

Valid Yjs updates can contain object-valued metadata despite a TypeScript string
annotation. A reproduced object title caused React rendering to throw. Metadata
is now treated as unknown and normalized to the existing frontend's trimmed
2–80 character title contract. Invalid updates retain the last valid title;
fresh hydration falls back to the database title without rewriting remote data.
Two actual Yjs regressions cover malformed values and valid recovery. The rendered
poll/reload/rename/reload regression passed with all 25 browser scenarios in
[Actions 38143436000](https://github.com/gaureshpai/syncroom/actions/runs/38143436000),
alongside 90 executable tests and 20 smoke contracts.
This guard does not constrain other members' document edit semantics. Frontend
length uses UTF-16 units, while PostgreSQL counts characters; the existing
validation difference for long astral-character titles remains.

Further consolidation exposed a GitGuardian generic-password finding in an older
isolated SQL test fixture. The fixture now generates its credential at runtime and
uses parameterized queries. Consolidation removes the flagged historical commit
from the active release ancestry while retaining the complete tested source tree
and existing PR audit links. Fresh checks are required on the replacement head;
the failing security check was not ignored or marked successful manually.

## Leave and historical changelog review corrections

PR 2 review found that the brand link could unload a pending save, and legacy
non-object changelog details could prevent upgraded rooms from opening. Brand
navigation now uses the same acknowledged document/rename drain as signout and
retains the authenticated session. Failed writes or rename recording keep the
room open for retry. A second acknowledged flush covers peer updates received
while the rename queue drains. Modified primary clicks retain native browser
navigation; only ordinary activation leaves the current room. Five rendered
regressions exercise these transitions.
The snapshot decoder retains historical events while treating array/scalar/null
details as absent display metadata; all other validation remains strict. Actual
PostgreSQL JSON rows and decoder regressions verify this compatibility without
mutating historical production data. New browser scenarios require current-head
CI before they can be counted as passed.

### Follow-up 35: native unload and edit-activity drain

Two subsequent Codex findings concern closing a tab with accepted pending writes
and leaving before the edit-activity debounce expires. The connection exposes its
actual persistence queue state, and the hook conditionally registers a native
beforeunload warning while writes remain unacknowledged. Clean and merely
hydrated rooms do not acquire the warning. Browser tests cancel native tab close
for pending document and title writes, then verify closure after acknowledgement.
Guarded room leave and signout explicitly drain the latest pending edit event and
wait for any already-started event. Failed events retain their payload for retry;
snapshot refresh failures do not resubmit acknowledged events. Four additional
UI regressions exercise these activity transitions. These new browser cases are
pending actual current-head CI verification; local type/lint checks alone do not
establish browser success. Activity logging is not exactly-once across ambiguous
network failures. A user who confirms the browser warning or forcibly terminates
the process can still discard pending work; no durable offline queue is supplied.

Initial follow-up 35 Actions run 38164808845 passed 92 executable tests and
20 smoke contracts but failed three of 37 browser cases (34 passed). Native
close cancellation exposed the upstream provider destroying its connection in
a bubbling beforeunload handler. The guard now runs in capture and prevents
that premature teardown while the browser prompts. Hydration-only bootstrap
writes remain durable but do not prompt; accepted user and peer changes do.
An independent review also found a newer activity request could start while
leave awaited its predecessor. The drain rechecks each in-flight request, with
success and failed-newer-request retry browser regressions. These amended
scenarios require fresh CI; the earlier failed run is not a passing result.

The second follow-up 35 run 38200913396 passed 93 executable tests, 20 smoke
contracts and 37 browser cases, but both cancelled-close save cases still failed.
At the window event target, capture alone did not establish listener precedence.
The guarded hook listener now registers before provider construction and stays
for the room lifetime, checking accepted pending changes at event time. The
provider itself already registers a permanent beforeunload listener. Clean rooms
do not prompt, and no private provider fields or dependencies are changed.
Fresh browser verification is required; prior cancelled-close failures remain
documented.

Follow-up 35 run 38201279249 passed all 93 executable tests, 20 smoke
contracts and all 39 browser cases, including native cancelled-close recovery.
Codex then identified a superseded activity failure could strand a newer payload
whose debounce had already fired. Requests now carry their edit version; owners
and waiting drainers continue after only superseded failures, while a current
failure still requires explicit retry. A clock-controlled regression holds the
older request, fires the newer debounce, fails the older RPC and requires the
latest event to be acknowledged without another edit or room leave. The new
40th browser scenario requires current-head CI before it is counted as passed.

Follow-up 35 run 38201682797 passed all 40 browser cases, 93 executable
tests and 20 smoke contracts, including automatic progress after a superseded
activity failure. Subsequent review identified native close could abandon a
rename RPC after its CRDT update was acknowledged. The unload condition now
also tracks outstanding/failed rename work and pending/in-flight edit activity.
Three additional native cases hold or fail those business operations after
document acknowledgement, cancel closure, recover and then close cleanly.
They await the client-acknowledgement snapshot refresh rather than treating
the mock server write as proof of client acknowledgement. Fresh 43-case CI
is required before these new scenarios are reported as passing.


The consolidated release head d5e6c26 passed 93 executable tests, 20 smoke
contracts and 43 browser cases in Actions 38202911238. Final Codex review found
the architecture learning card still taught retired snapshot upserts. The guide
now describes the authenticated validated immutable append path and read-only
legacy seeds. A rendered regression opens/closes the guide while an append is
held, verifies acknowledgement without reconnecting, then reloads/rejoins and
checks durable content. This correction amends the release PR rather than
creating a cosmetic-only PR; its new 44th browser scenario needs fresh CI.

## PR 1 follow-up: invitation batch lifetime

Codex finding [4250735644](https://github.com/gaureshpai/syncroom/pull/1#discussion_r4250735644)
identified an invitation batch missing from the unload guard and room-leave drain.
The workspace now retains the batch promise through session lookup and every
sequential recipient request. Native close warns while it is pending; cancelling
the close keeps the connection and eventual sent/failed result intact. Room leave
and signout await the complete batch before clearing the room/session. New batches
cannot start during that drain. Failed or ambiguous results interrupt the attempted
leave and reopen Share room with the partial result; no mail is automatically
resent. A later explicit leave remains possible after reviewing the result.
Snapshot refresh is separate from delivery acknowledgement, so a failed refresh
does not replace a successful delivery result with a retry prompt.

Four rendered regressions hold the second recipient after the first succeeds,
then exercise cancelled native close, room leave, signout and an ambiguous second
recipient outcome. Services are simulated; no real email is sent. A user who
confirms native unload or forcibly terminates the browser can still abandon an
in-flight batch. The warning is not a persistent delivery ledger or an exactly-once
mail guarantee.

Local follow-up validation passed all 96 executable tests, 20 smoke contracts and
50 production-build browser scenarios, with no failures/skips; TypeScript, lint
and formatting also passed. Chromium 154 was supplied by the cloud machine.
Remote checks and Codex review must be observed on the new pushed head separately.


## PR 1 review loop: ambiguous invitation acceptance

Codex review of `4b91a21` completed with a new finding:
[4251003643](https://github.com/gaureshpai/syncroom/pull/1#discussion_r4251003643).
The original invitation-unload finding is resolved, and Actions
[38288568689](https://github.com/gaureshpai/syncroom/actions/runs/38288568689)
passed verification and all 50 browser scenarios on that commit.

Migration 008 and the fresh schema now record `accepted_by` at initial acceptance.
The locked RPC returns the original invitee's existing membership for retries,
without another join event or changed acceptance timestamp. Wrong accounts,
expired invitations, removed memberships and historical accepted rows lacking
an actor remain rejected. Historical membership grants are preserved without
backfilling an unverifiable actor. The returned role reflects actual membership,
including an existing owner receiving an invitation to their own room.

All 97 executable tests and 20 smoke contracts pass locally. The original-schema
upgrade/reapply regression exercises migration 008 and preserves legacy accepted
rows. Four invitation browser scenarios pass against the production build,
including an actual PGlite/PostgreSQL grant whose response is lost before reload:
the retry recovers the existing membership and inserts only one join event.
TypeScript, lint, formatting and production build pass. Hosted migration 008
has not been applied; rollout instructions now require all eight migrations.
Fresh remote CI and review are required on the follow-up head.
