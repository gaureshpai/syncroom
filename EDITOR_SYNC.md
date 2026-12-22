# Audit and validation

[Supabase setup and architecture](docs/HOSTED.md) · [Migration and rollback](docs/MIGRATION.md) · [Earlier test results and current commands](docs/VERIFICATION.md)

This guide covers the editor with SQLite. The site starts in legacy mode unless you select the editor explicitly. See [site modes](README.md#site-modes) before starting.

[Setup](EDITOR.md) · [Technical architecture](ARCHITECTURE.md) · [Operations and recovery](OPERATIONS.md)

## Audit

The initial Git revision `8dc64ab` described an educational room sandbox with local tab collaboration, sample presence, comments, activity and a learning map. By `f134f57` the implementation required Supabase authentication, Realtime and Postgres. The setup guide still described magic links while the app had evolved to password sign-in. The previous room provider seeded plain Y.Text from a string and stored titles in a Y.Map. The old smoke script searched source files for expected text. The locally cached origin/audit/01-retire-legacy-api docs/AUDIT.md and docs/ROLLOUT.md describe 35 stacked audit branches, membership, acknowledgements, recovery and coordinated hosted migration. The standalone working tree is based on f134f57. At the follow-up check, the local origin/master reference had advanced to 7867c69. This historical audit predates relocation. The current site preserves the legacy implementation as the default mode. The measurements below and in [prior results](docs/VERIFICATION.md) predate consolidation.

## Reproduce

Run `pnpm check`, `pnpm test`, `pnpm test:model`, and `pnpm build`. The route test creates an isolated SQLite database and calls the actual POST handler. The Quint room and outbox models simulate two logical replicas, offline edits, in-flight acknowledgements, response loss, reconnect and access revocation. The model checks abstract set properties over randomized traces. It cannot establish correctness of the concrete Yjs binding or network implementation.

After building, run `pnpm test:browser`. The test starts Next in process on a random loopback port with a fresh temporary database and shuts it down on completion. Use browser builds matching the pinned Playwright package. Obtain approval before downloading them. The test creates three synthetic accounts and a room. The temporary database is kept under the OS temp directory for diagnosis.

## Local verification on 22 December 2026

Windows, Node 24.11.1, pnpm 11.9.0, Next 16.5.3, React 19.3.1 and Yjs 13.6.33. Plain pnpm install passed. The optional protobufjs postinstall is disabled. No remote data migration or deployment was performed.

| Check | Result |
| --- | --- |
| pnpm check, pnpm test, pnpm build | Passed. Route assertions include bad passwords, invitation reuse, unknown shared roots, viewer denial, concurrent XML edits, duplicate delivery, independent disk read, binary history replay, session mismatch, logout and deletion. |
| pnpm test:model | Passed 1,000 randomized traces per model at up to 30 steps. Seeds 0x1ee9714e7f7f9e and 0x73e78e40fe45c with the TypeScript backend. |
| pnpm test:browser | Passed on the production build with three isolated Chromium 161.0.8219.4 processes. Health returned ok on loopback port 61956. UI creation, two invite roles, bold text, concurrent edits, peer caret, comments, 390 px viewport width, offline editing, reconnect, page closure and replay, reload, offline downgrade rejection and live removal passed. |
| pnpm format:check and git diff --check | Passed. |
| pnpm lint | Passed with zero warnings or errors across 33 files. All 15 print style overrides were removed. The lint command now fails on warnings. Node reports experimental SQLite and type stripping APIs. |

Three GPT-6.3 Astra subagents implemented the server, editor and shell. Cross-review caught continuous-typing delays, queued changes on downgrade and insecure-context UUID usage. An independent GPT-6 Luna review flagged the unverified account identifiers, bearer invitations and persistent disk requirement. Local accounts and private links deliberately replace hosted identity verification and email delivery. No QNT agent was available. Quint models were run as an additional validation method. No trusted poteto mode skill was found.

The original browser run used independent Chromium sessions on one machine. Follow-up results appear below. The desktop editor is a flowing page with print and HTML/text export. Full Google Docs pagination, tracked suggestions, DOCX fidelity, anchored comment threads, and a version restore UI are outside this build.

## Recovery and collaboration drills on 22 December 2026

All runs used synthetic accounts, new temporary SQLite files and production Next.js builds bound to loopback. No existing database was copied, modified or restored. See [how to run the drills](OPERATIONS.md#run-the-checks).

### Backup and restore

The [recovery test](scripts/resilience.mjs) stopped a dedicated [test server](scripts/test-server.mjs), copied the database and any matching sidecar files, then changed the original test room. A second copy made from the backup retained the old title, text, comment and viewer restriction. A viewer write returned 403. New edits on the restored copy survived a restart. Reopening the original showed only its own changes. The backup database SHA-256 digest was unchanged.

A second drill exited the child process immediately after the server acknowledged an edit. The write-ahead log was present and nonempty. Reopening a copy of that file set recovered the acknowledged edit. SQLite integrity and foreign-key checks passed. Replaying the stored updates reproduced the snapshot text and comments. This exercises a process exit with a working OS and disk. It does not simulate removing power or losing the storage device.

### Sustained writes

Sixteen separately authenticated Yjs clients edited a single room over HTTP for 120.28 seconds. Each tried to insert a unique token every 450 ms, waiting for its previous request to finish. Timing includes local edit creation, the round trip and applying the response. These were API clients on the server machine. Other local testing overlapped the run.

| Measurement | Result |
| --- | ---: |
| Successful writes | 4,224 |
| Failed writes | 0 |
| Average writes per second | 35.12 |
| Median write latency | 149 ms |
| 95th percentile | 254 ms |
| 99th percentile | 330 ms |
| Slowest write | 418 ms |
| Final encoded snapshot | 109,174 bytes |

After one final sync per client all 16 had identical text with each expected token exactly once. SQLite integrity, foreign keys and history replay passed. This single run does not establish maximum capacity. It did not cover multi-hour load, near-limit documents, separate networks or concurrent rooms.

The repeat run after the print changes completed 4,224 writes in 120.32 seconds with no errors. All 16 clients converged. Throughput was 35.11 writes per second. Latency was 165 ms at the median, 278 ms at p95, 352 ms at p99 and 393 ms at maximum. The final encoded snapshot was 108,929 bytes. Database integrity, foreign keys and history replay passed again.

### Browser interoperability

On 22 December 2026 the same production build passed three runs of [scripts/browser.mjs](scripts/browser.mjs). Each ran against a fresh temporary SQLite database and a random loopback port. All browsers ran on one Windows computer.

| Command | Owner | Editor | Viewer | Result |
| --- | --- | --- | --- | --- |
| `pnpm test:desktop` | Google Chrome 159.0.8154.113 | Microsoft Edge 159.0.4402.72 | Brave 1.101.67 | Passed, port 65128 |
| `pnpm test:devices` | Chromium 161.0.8219.4 | WebKit 27.2 | Firefox 162.0.1 | Passed, port 51061 |
| `pnpm test:browser` | Chromium 161.0.8219.4 | Chromium 161.0.8219.4 | Chromium 161.0.8219.4 | Passed, port 61956 |

The desktop run launched three signed installed applications in headed mode. Windows showed separate Syncroom windows for Chrome, Edge and Brave under process IDs 17488, 3084 and 10936. Each used a temporary profile. Brave's Windows product version was 159.1.101.67 and its reported Chromium engine was 159.0.8154.113. No desktop viewport or mobile device emulation was used. All three installed products use Chromium.

The managed runs used project Playwright 1.66.1. Its own installer supplied Chromium headless shell revision 1260, WebKit 2413 and Firefox 1589. The mixed run used a 390 × 844 touch viewport for WebKit. The earlier Firefox protocol mismatch was resolved by installing the matching builds. These checks use the project script directly without alternate driver imports or executable overrides.

#### Scenarios verified in all three runs

1. Register three accounts through the UI. Create a document, generate editor and viewer links in Share, open each link in its own browser and check that the viewer cannot edit.
2. Send bold text from the owner. Insert different text concurrently in the owner and editor windows. Verify both additions in all three windows and compare editor text. Check the remote caret and a shared comment.
3. Set owner zoom to 150%. Emulate print media in every browser and check that the paper uses normal scale, the document stays visible, scrolling no longer clips it, and the header, toolbar, comments, stats and peer carets are hidden. Return to screen mode and verify zoom restoration. No physical printer was involved.
4. Disconnect the editor through Playwright, edit on both sides, verify presence expiry, reconnect and check both changes and the returning collaborator.
5. Discard one successful save response after the server commits. Verify that the client returns to Saved and the viewer sees one copy of the text.
6. Edit offline again, navigate the editor away to a blank page, reconnect and reopen the room. Verify replay in the viewer and persistence after an owner reload.
7. Queue another offline edit and downgrade that editor to viewer through Share. Verify read-only access after reconnect and that the rejected text is absent from the owner and downgraded editor. Remove the account and verify that the open editor disappears.

The browser runner checks for page errors and sets a failing exit code on assertion failures. No physical second device, real phone keyboard, Wi-Fi handoff, long outage, hardware power loss or physical print output was tested.
