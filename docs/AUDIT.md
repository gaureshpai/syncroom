# Syncroom audit and verification

Audited target: `master` at `f134f57af4828cdc5e386c60bbf017767f86e953`.
Execution: cloud workspace, independent of the user's laptop. No PRs were
merged, auto-merge was not enabled, and no hosted production settings or SQL
migrations were applied. Test email delivery uses mocks only.

## Dependency and review order

The PRs form a linear stack. Review/land them in numeric order and retarget
each successor to master after its predecessor lands. Deploy the reviewed SQL
migrations together with the corresponding client changes; older snapshot
writers must be reloaded after migration 003.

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

- Review and apply migrations 001–005 to a disposable Supabase preview project
  first. Hosted schema and Realtime behavior were not exercised with credentials.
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
