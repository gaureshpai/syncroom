# Earlier editor verification and current commands

All measurements below belong to earlier builds before consolidation into one site. Commands now point to the repository root. Verify the integrated build separately. Earlier browser versions and suite counts may differ from the pinned root versions.

At the time of these checks the prototype lived separately. The root smoke script passed 20 checks. Root Biome lint and format passed on the LF Git archive (87 and 85 files). A raw Windows checkout had line-ending differences. No bulk format was applied. Five dependency-free legacy suites passed 19 tests on health, text exports, retired endpoints, search and room presentation. These local checks are a subset. GitHub Actions runs the full root workflow separately on pull requests. To repeat this subset from the repository root on Node 24 with root dependencies installed, run

```powershell
node scripts/smoke-test.mjs
pnpm test:legacy
```

This run used synthetic users and disposable databases. The original LAN process stayed separate. The Windows production build ran from the earlier editor worktree with installed locked dependencies, no production environment file and a separate .next directory. No hosted deployment or migration ran.

## Reproduce

Use Node 24, pnpm 11, the project lockfile and already-installed Playwright engines. The run used Node 24.11.1, Playwright 1.66.1, Quint 0.35.0 and Docker Desktop's Linux engine 29.5.3. For a new machine obtain approval for any required downloads first. Use an isolated checkout with no real secrets or database files. Never rebuild a directory serving a running instance. Run each command from the repository root and check its exit code.

```powershell
$env:NEXT_TELEMETRY_DISABLED='1'
$env:pnpm_config_verify_deps_before_run='false'
$env:pnpm_config_offline='true'
pnpm check
pnpm lint
pnpm format:check
pnpm test
pnpm build
pnpm test:model
pnpm test:e2e
pnpm test:editor
pnpm test:devices
pnpm test:desktop
pnpm test:restore
pnpm test:load
docker image inspect postgres:16 --format "{{.Id}}"
docker image inspect syncroom-root-deps:node24 --format "{{.Id}}"
pnpm test:migration
pnpm test:hosted
pnpm test:cutover
pnpm test:docker
```

The installed desktop suite requires Windows, interactive desktop access and installed Chrome, Edge and Brave. The browser tests use Playwright from the project. The E2E cases run with one Chromium worker, zero retries, 90 seconds per case and 15 seconds per assertion. The server uses loopback. Leave SYNCROOM_TEST_URL unset when running manually. Docker supplies a per-run instance ID that must match the fixture health response before the suite writes data. Test artifacts can contain synthetic account information.

Docker requires local images. Follow [the dependency image instructions](OPERATIONS.md#disposable-integration-checks) with an approved local pnpm tool context before inspecting the image. The final runner uses --no-cache for the app build, checks dependency declarations, lockfile and workspace against the prebuilt local Linux dependency layer, and disables networking. It does not reinstall dependencies. Rebuild the dependency layer on lockfile changes. Dockerfile.test receives allowlisted source, runs check, test:editor-unit and build, then runs as node with an anonymous data volume and no network. A temporary host loopback relay via docker exec drives the browser. PostgreSQL fixtures use postgres:16 with pull disabled, no network, no published ports or bind mounts, and isolated trust authentication. Browser and mock gateway processes run on host loopback. This is not a full Supabase stack.

## Results

| Check | Result |
| --- | --- |
| TypeScript, strict lint, format and Next production build | Passed. Zero lint warnings. Generated Next declarations and Playwright result files are excluded from formatting. |
| pnpm test | 14 passed. Seven SQLite and route cases, one mocked Auth and PKCE suite with multiple assertions, six legacy content tests. |
| Earlier editor E2E suite, now pnpm test:editor | 9 of 9 passed. Public information pages, retired API rejection and draft comparison, damaged-slot retention after role restoration, login and reload, room isolation and deletion, concurrent offline edits in both reconnect orders, invitations and viewer boundaries, account-specific offline recovery. |
| pnpm test:docker | 9 of 9 passed in the isolated Linux app. SQLite integrity, foreign keys, restart, fresh login and exact Yjs text verified. The temporary app container, volume and test image were removed. |
| pnpm test:devices | Passed with Chromium 161.0.8219.4, WebKit 27.2 and Firefox 162.0.1. WebKit used a mobile viewport. No physical devices were tested. |
| pnpm test:hosted | Passed. Real PostgreSQL, Yjs, two independent Next processes and a restarted process. Local substitutes for GoTrue, Storage and the PostgREST transport. Chromium 161.0.8219.4 exercised the hosted UI using synthetic sessions. |
| pnpm test:migration | Both snapshot and append fixtures passed. Stale inventory, interrupted transaction, retry, unchanged Auth and source history, title and text equivalence, role mapping, stale writers, offline replay and guarded rollback. |
| pnpm test:restore | Passed. Verified independent writes, role and comment recovery, restart, abrupt exit, WAL replay, integrity, foreign keys and unchanged backup hash. |
| pnpm test:load | 16 local HTTP clients in one SQLite room, 4,144 edits in 120.23 seconds, 34.47 writes/s. End-to-end sync latency p50 221 ms, p95 478 ms, p99 653 ms, max 874 ms. Clients converged. History replay and integrity passed. |
| pnpm test:model | The deterministic lost-response trace and all six positive properties passed with 1,000 maximum samples and 30 maximum steps per model. Exit 0. |

The synthetic [video](Syncroom-demo.webm) recorded the relocated build. Playback verified 39.88 seconds, 1440 × 900 and 997 frames. Credentials and invite redemption precede recording. The video covers the local editor and reconnect workflow only.

The load test aims for one edit per client every 450 ms and checks every token after the run. It shared the workstation with other checks. These measurements are not a hosted benchmark or capacity guarantee.

## Desktop runs

The relocated headed run passed on loopback port 49155 with all three start and end zoom and visual scale readings equal to 1. The mixed-engine run passed on port 59155. Three independent headed processes used temporary profiles and native viewports. Chrome 159.0.8154.113 was owner, Edge 159.0.4402.72 editor, and Brave 1.101.67 viewer. Brave's Windows product version was 159.1.101.67 and its Chromium engine reported 159.0.8154.113. All three products use Chromium.

The first integrated headed run passed on port 60080. A delayed Ctrl++ may have affected it, so it is inconclusive for default zoom. The fresh repeat passed on port 58770. It used new processes and temporary profiles, reset zoom with Ctrl+0 on a blank page, and checked Chromium layout metrics. All three browsers reported page zoom 1 and visual scale 1 at the beginning and end. These readings are independent of the application zoom control. There was no manual test step.

Both workflows cover three signups, room creation, editor and viewer invitations, print layout and restoration of app zoom, rich text, cursors, comments, concurrent edits, presence expiry, a lost response, offline page exit, recovery, reload, simultaneous offline edits in both reconnect orders, downgrade with unsent edits and removal.

## Hosted checks and limits

The route rejects missing publishable configuration at readiness and rejects a public bucket. A mismatched site and cross-origin request cannot start sign-in. Unconfirmed identities cannot use a session or redeem a link. A different verified user cannot consume the intended recipient's token. The owner and editor are forced to read the same version, one commit conflicts, and both edits survive the retry. The test kills a process after commit before response, reopens through a new process and verifies a duplicate submission leaves the replay log unchanged. SQL explicitly flags duplicate versions. Upload and download preserve binary bytes. A viewer can read but cannot upload, and removal blocks further downloads. The browser shares by recipient and waits for a 12.5-second delayed commit and a fresh reload.

The relocated build before the recovery fix returned Saved after restoring edit access and failed one of seven tests. A subsequent Docker run passed seven of eight, exiting 1 because both the recovery warning and Next's route announcer matched the alert locator. The wrapper's strictEqual reflected the worker failure. Filtering to the actual warning exposed the later assertions. In the first expanded nine-case host and Docker runs the comparison test timed out on a wrapping label. The accessibility snapshot contained the expected text. Targeting the named textbox fixed it. The two focused cases then passed 2/2. The next complete host and container runs passed all nine cases, including the compare and recovery tests. The container restart verified a fresh login and the persisted Yjs document.

The initial E2E selector also matched Next's hidden announcer. Scoping it to the error message fixed that test. An exact whole-element text selector timed out in the first hosted browser test. The repeat verifies the text in each labeled document body and after reload. The migration rehearsal initially tried to create the map in pg_catalog. Qualifying the private schema fixed it. Model syntax errors during development were corrected. The final legacy snapshot counterexample is intentional and separate from those failures.

## Expected nonzero result

```powershell
.\node_modules\.bin\quint.cmd run scripts/ack_compare.qnt --backend=typescript --invariant=legacyInvariant --max-samples=1000 --max-steps=30 --seed=0x1a4f5fe53e89c9 --verbosity=2
$LASTEXITCODE
```

Expected and observed **exit 1**, with a violation of legacyInvariant. An acknowledged edit disappears under snapshot replacement. The union model retains both edits. See [model details](MODELS.md). A different error is not a passing result.

No real Google consent, confirmation email, hosted API, live Storage policy, provider failover, production backup or live migration was tested. See [hosted approvals](HOSTED.md) and [cutover rehearsal](MIGRATION.md).

## PR follow-up

Codex identified a failed-storage downgrade path. The added browser test makes outbox writes throw QuotaExceededError, edits offline, demotes the writer and reconnects. It verifies read-only status, exact downloaded draft text, an unchanged owner document and an active unload guard. This protects an open tab. It cannot recover memory after tab closure. CodeRabbit supplied a walkthrough on the free plan with no inline fixes.

The migration tests now reject unattached snapshots and updates, unconfirmed member accounts and converted documents over the default Vercel limit. Both legacy fixture layouts passed the added checks. No production rows or credentials were used. On PR head 89467cd the parent GitHub Actions workflow passed 112 regression tests and 62 browser cases. The subsequent local ten-case host and Docker suites passed, including the quota test. Docker also verified a fresh login and the persisted document after restart. The original nine-case results in the table predate that change.

On GitHub's Linux Docker run at 89467cd, the viewer already saw draft text before edit access was restored (8/9 passed). Offline emulation alone did not establish an unsent update or a committed downgrade. Both downgrade tests now intercept the writer's API requests before typing and await the owner's successful role response before reconnecting. The server copy must remain unchanged while the writer lacks permission. These controlled scenarios are separate from the mixed-browser reconnect and post-commit response-loss tests.

## In-flight write investigation

The failed Linux trace showed text already visible to a viewer. It did not capture server acceptance time. Text visible after a downgrade is valid if the update committed earlier. The evidence cannot distinguish a lost acknowledgement from a request that never reached the server. The original cause remains unconfirmed.

From the built repository root run these checks in sequence with installed dependencies and isolated local images.

```powershell
pnpm exec playwright test --config=playwright.editor.config.mjs --grep "in-flight downgrade|regaining edit access|storage failure"
pnpm test:hosted
pnpm test:docker
```

The browser cases log monotonic milliseconds for the submitted request, forwarding, server response, access change and response delivery. These are bounds on SQLite commit time, not database timestamps. The route responds after COMMIT. The accepted case holds the real HTTP 200 response while the owner downgrades. The rejected case holds the outgoing request until the access change succeeds, then forwards it and expects 403. Both compare the owner's copy and the viewer's read-only text across reload. A third case drops the response after a confirmed commit. Both rejected writes and writes without a received acknowledgement retain queued edits. The strictly offline case rejects fetch before transmission and reopens the owner document to confirm an empty baseline. A browser-reported abort alone cannot establish that a request was unsent. Regrant must drain the queue and show exactly one copy after reload.

The hosted fixture independently pauses an editor request between the initial authorized read and the PostgreSQL commit, or after the SQL transaction and before its response. The gateway logs SQL start and finish, access change start and confirmation and SQL status on its own monotonic clock. A pre-downgrade commit must add one history row. A post-downgrade commit must add none. Owner and viewer must agree in either case. No production traffic or server hooks are needed.

Local focused run, four of four passed. Each row below uses milliseconds relative to the start of that case. The hosted timings are from a separate run against disposable PostgreSQL.

| Case | Observed order and result |
| --- | --- |
| Browser, early commit | Response at +39.7 ms, downgrade confirmed at +99.5 ms, 200 released at +933.1 ms. Shared text visible and queue empty. |
| Browser, late request | Downgrade confirmed at +58.1 ms, forwarded at +72.7 ms, 403 at +91.9 ms. Draft recovered after regrant. |
| Hosted, early commit | SQL completed at +263.4 ms, role change confirmed at +579.6 ms. 200 and one new history entry. |
| Hosted, late commit | Role change confirmed at +431.8 ms before SQL started. 403 at +892.0 ms with no additional entry. |

## Five reviews of the relocated branch

| Review | Finding and response |
| --- | --- |
| Security and Auth | Failed password attempts now throttle in PostgreSQL before acquiring the room writer lock. A password login cancels stale PKCE cookies. Failed remote revocation still closes the local session with a warning. A successful standalone invite redemption spends the link even for an existing editor. |
| Code quality | A corrupt browser slot stopped replay of later records but could be deleted on acknowledgement. Only successfully applied slots now join the acknowledgement batch. Damaged slots remain visible. Restored editor permissions trigger recovery without a reload. |
| Durability and migration | Checked outbox ordering, CAS, rollback, retry and controlled process death. Browser eviction, power failure and missing old devices remain unverified. Added an HTTP test across conversion, role checks and a post-restart write. |
| Tests, CI and Docker | Added a prototype workflow, raised the Node minimum for registerHooks, check the dependency image against the lockfile and workspace hashes, separate Docker output, and fail hosted browser checks on page exceptions. The first candidate CI run read the root pnpm pin and stopped during setup. The prototype workflow selected its own manifest after that failure. The current build uses the root manifest. |
| Release and documentation | Separated root and candidate environment names, health semantics, preview risks and domain gates. The cutover checklist now requires device and origin reconciliation before redirecting. |

## Independent review and follow-up

The server and editor agents used GPT-6.3 Astra for database, route, sign-in, conversion and test work. GPT-6 Luna reviewed the legacy behavior and drafted comparison models. The parent integrated the code, revised the models and ran the combined checks. The editor review led to required configuration validation in health, canonical-site rejection before sign-in, a shared server sync deadline and a longer client deadline, and explicit duplicate acknowledgments. Polling cost remains a deployment concern.

An additional headless run passed four of five tests. In the second offline round the trace showed that the three pages agreed on the wrong insertion point for the test setup. The new suffix was at the beginning after reload. The test now navigates with Control+End and verifies that no document text remains after the caret before typing. It retains the original convergence and formatting assertions. To stress this scenario separately, run

```powershell
.\node_modules\.bin\playwright.cmd test --config=playwright.editor.config.mjs --grep "simultaneous offline" --repeat-each=3
```

After that fix the full host suite passed 5/5, the targeted repetition passed 3/3, and Docker passed 5/5 plus restart. The mixed-engine run and a second fresh headed run on port 63856 passed as well. Chrome, Edge and Brave again reported page zoom 1 and visual scale 1 at start and finish. These historical results predate relocation.

## Tooling and sources

The requested [poteto-mode](https://github.com/cursor/plugins/tree/559923e0c8236ab1ca43d0ccf56a634248053548/pstack/skills/poteto-mode) Markdown installation contains 25 files verified against Git blob hashes. Build the Lever led to the reusable migration rehearsal. Make Operations Idempotent led to retry and duplicate checks. Prove It Works led to verification of persisted text after process and container restarts. The [bro](https://github.com/cursor/plugins/tree/main/pstack/skills/bro) instructions were read and applied to simplify explanations and the approval steps. Cursor-specific agent types, commands and executable helpers were not installed or used. Both skills are now listed by Codex.

## Main-worktree follow-up

The initial Node 24 smoke bootstrap exited 7 before the first test. The compiled backend imported lib/hosted/mail.mjs, absent from the explicit source list in the earlier smoke script, now scripts/editor-smoke.mjs. The original failed tree contained auth.mjs and backend.mjs only in that directory. Adding lib/hosted/mail to the list fixed the import. A later shell that printed a failing log and exited successfully was excluded from passing evidence.

For a serial control, an isolated Node loader omitted only that entry in memory. It reproduced ERR_MODULE_NOT_FOUND and exit 7. With the entry restored, one serial and two simultaneous smoke processes each passed 7/7 with exit 0. Each process had its own TEMP and TMP. The smoke runner actually calls mkdtempSync under the project and reuses its first disposable SQLite file only across restarts in that process. Instrumentation of creation and removal recorded nine distinct directories in the corrected runs, all removed by their creators. The failing bootstrap never reached normal teardown. No shared cleanup was observed.

Run this PowerShell block from the repository root in a fresh shell. Each log records one task. Preserve the native result before reading output. For the expected negative model check use [the model guide](MODELS.md) separately.

```powershell
$logs = New-Item -ItemType Directory -Path (Join-Path $env:TEMP ([guid]::NewGuid().ToString()))
foreach ($task in 'check','lint','format:check','test','test:model','build','test:e2e','test:editor','test:restore','test:hosted','test:cutover','test:migration','test:docker','test:browser','test:devices','test:load') {
  $log = Join-Path $logs.FullName ($task.Replace(':','-') + '.log')
  pnpm $task *> $log
  $rc = $LASTEXITCODE
  "$task exit=$rc" | Tee-Object -Append -FilePath (Join-Path $logs.FullName 'results.txt')
  Get-Content $log -Tail 5
  if ($rc -ne 0) { exit $rc }
  if (Select-String -Path $log -Quiet -Pattern 'ELIFECYCLE|Test failed\. See above') { exit 99 }
}
```

Type checking, lint, formatting, tests and production build each exited 0. The test script passed 7 smoke tests, 10 Node tests and the device inventory self-test. Windows Chromium and the Linux Docker app each passed 13/13. Container restart and fresh login recovered the saved content. Backup and restore, WAL recovery, crash handling and the Chromium collaboration drill exited 0. Both migration fixtures passed dry run, stale plan, forced abort, equivalence, write fencing, offline recovery and guarded rollback. The hosted fixture passed PostgreSQL permissions, competing commits, forced post-commit crash, reset and local logout UI, recipient checks and private file access. It uses a local Auth and Storage simulation. Mail transport used synthetic responses only.

The six bounded Quint checks and deterministic lost-response trace passed. The separately seeded legacy replacement property produced the expected violation with exit 1. A finite model cannot establish eventual delivery. The application checks independently exercised a lost HTTP response, retry without duplicate text, server acceptance before downgrade and rejection after downgrade. No fixture establishes the absence of pending edits on real devices.
