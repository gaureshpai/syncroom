# Running and recovering Syncroom

> Run browser tests in a disposable checkout. The legacy Playwright server rebuilds `.next` with fixture settings on port 3100. Never serve that build to users. Build separately with the intended environment.

[Supabase setup and architecture](HOSTED.md) · [Migration and rollback](MIGRATION.md) · [Earlier test results and current commands](VERIFICATION.md)

This guide covers the editor with SQLite. The site starts in legacy mode unless you select the editor explicitly. See [site modes](../README.md#site-modes) before starting.

[Quick start](EDITOR.md) · [Technical architecture](ARCHITECTURE.md) · [Test evidence](EDITOR_SYNC.md)

Reload older clients after accounting for pending edits. The current editor binds account actions to the displayed identity. Older clients may omit that check. Export memory-only drafts before reloading or closing a tab.

## Start a local instance

Use Node 24 and pnpm 11.25.0 in a clean shell with no production settings. The example creates a disposable file. Keep its printed path to reopen it. Run these PowerShell commands from the checkout. Installation needs access to the package registry unless the packages are already cached. The running editor needs no hosted service.

```powershell

node --version
pnpm --version
pnpm install
$env:SYNCROOM_SITE_MODE = "editor"
$env:SYNCROOM_BACKEND = "sqlite"
$env:SYNCROOM_DB = Join-Path $env:TEMP ("syncroom-" + [guid]::NewGuid() + ".sqlite")
Write-Output $env:SYNCROOM_DB
pnpm build
pnpm start --hostname 127.0.0.1
```

For development, use `pnpm dev --hostname 127.0.0.1` instead of building and starting. Stop the foreground process with Ctrl+C. Use a single server and a persistent writable disk. The loopback address only works on that computer. Other devices need a trusted HTTPS address that routes to the same instance.

For a persistent database, set `$env:SYNCROOM_DB` to a private absolute file path in the server terminal before starting. Missing directories and a new database are created on first database use. An incorrect path can therefore look like an empty workspace. Keep the file outside public or synchronized folders.

## Check a running instance

From another PowerShell window run

```powershell
Invoke-RestMethod http://127.0.0.1:3000/api/health
```

Expect `service=syncroom`, `status=ok`, `persistence=sqlite` and `transport=http`. This [health check](../app/api/health/route.ts) opens the database and reads the rooms table. It cannot confirm that the intended database was selected or that a write will succeed.

For a write check, use a disposable room and two separate browser profiles. Create an editor link in the owner profile and open it in the second profile. Type a different sentence in each, wait for **Saved**, then reload both. Both sentences should remain. Change the second account to viewer and confirm it can read but cannot type.

## Respond to save problems

| Symptom | What to do |
| --- | --- |
| Saving… | Leave the tab open while the server confirms the batch. Saved means this tab has no queued edits. Other tabs may still be catching up. |
| Offline · changes on this device | Preserve this profile and site data. Reconnect using the same address, account and room. Wait for Saved and verify from another client. |
| Keep tab open or storage full | Copy or download the visible draft immediately. Some edits may exist only in memory. Keep the tab open until the server confirms them. |
| Reconnecting… | Check the server and network. A fresh page needs a live session and room authorization. A cached draft alone cannot open the editor. |
| Disconnected or permission error | Check the signed-in account and current role. A downgrade can replace the editable draft with the authorized read-only document. Pending local edits may replay if write access is later restored. |
| Document too large | Preserve any visible content. Check the size limits in the architecture guide. Repeated retries cannot make an oversized update fit. There is no automatic splitting or recovery interface. |
| Missing rooms or HTTP 503 | Check the working directory, database path, disk space, file permissions and server logs. Preserve existing database files before changing paths. |

Do not clear browser storage to troubleshoot unsaved work. Offline recovery covers document edits and comments. Creating rooms, sharing, renaming and signing in require the server.

## Back up and restore

1. Ask users to stop editing and wait for **Saved**. A database backup excludes unsent browser changes.
2. Stop every process using this database. Copy the database and any matching `-wal` and `-shm` files together into a new private, dated directory. Keep the originals intact. Protect copies like account and document data.
3. To test a restore, make a second copy of the backup in a separate directory. Point `SYNCROOM_DB` at that copy. Start on a different loopback port with `pnpm start --hostname 127.0.0.1 --port 3100`. Use a fresh browser profile to avoid replaying pending edits from the original instance.
4. Check health on port 3100. Sign in, inspect known documents and permissions, then test a new edit and restart against the copy. Review old sessions, unused links and membership changes that the backup may restore.
5. Only after verification, stop the test instance and select the verified database for normal use. Keep the previous database until the result is accepted. A full restore rolls back all rooms and accounts together.

The [recorded recovery drills](EDITOR_SYNC.md#backup-and-restore) verified a stopped-server restore and recovery after an abrupt process exit using disposable databases. Keep an independent backup for disk loss.

## Run the checks

```powershell
pnpm check
pnpm lint
pnpm format:check
pnpm test
pnpm test:model
pnpm build
pnpm test:editor
pnpm test:live
pnpm test:e2e
pnpm test:browser
pnpm test:restore
pnpm test:load
pnpm test:devices
```

The [route test](../scripts/editor-smoke.mjs) uses an isolated database. The [room](../scripts/room.qnt) and [outbox](../scripts/outbox.qnt) models simulate delivery and access changes. The [browser test](../scripts/browser.mjs) starts its own production server on a random loopback port and uses a temporary database. Use the matching Chromium, Firefox and WebKit builds from Playwright. Obtain approval for any downloads first. The running app does not need these test dependencies. No global driver, browser paths or copied scripts are required.

The integration checks run locally after the build. Each uses new temporary data. The recovery and load scripts print their temporary directory. Synthetic files remain available for diagnosis.

- `pnpm test:restore` starts and stops isolated servers, verifies a backup on a separate copy and deliberately exits one test process to check recovery. It never stops the normal application.
- `pnpm test:load` runs 16 writers against one temporary room for two minutes, checks every token and verifies database integrity. Allow extra time for setup, final synchronization and replay.
- `pnpm test:devices` launches Chromium, WebKit with a touch viewport, and Firefox using the pinned project Playwright package. The ordinary `pnpm test:browser` uses three Chromium processes.
- On Windows, run `pnpm test:desktop` separately in an interactive session. This opens visible Google Chrome and Brave windows from Program Files and Edge from Program Files (x86). All three must be installed at their standard paths. Each process gets a fresh temporary profile, with its native desktop viewport. The test closes only its own instances. It exercises the Share dialog, including removal of a synthetic account. See [results and versions](EDITOR_SYNC.md#browser-interoperability).

For a physical-device check, use a disposable room on one trusted HTTPS host reachable by both devices. Use separate accounts. Confirm simultaneous typing, move the phone offline, edit on both devices, reconnect and compare the results after reload. Repeat with a downgrade while offline. A loopback address on the phone points to the phone itself.

## Disposable integration checks

Run from the repository root with the production build, installed browsers and approved Docker images. Keep real credentials and databases out of the test checkout. Run each command separately and stop on any nonzero exit. The editor E2E suite uses `pnpm test:editor`. The legacy suite uses `pnpm test:e2e`. The unit command `pnpm test` runs both legacy and editor regressions. Use `pnpm test:editor-unit` for the editor subset.

```powershell
docker image inspect postgres:16
pnpm test:migration
pnpm test:hosted
pnpm test:cutover
```

The hosted checks use local Auth and Storage fixtures and disposable PostgreSQL. The cutover check exercises the root site with simulated password login and migrated membership. Neither command verifies live Google OAuth.

For the isolated Linux build, set `$tool` to the verified unpacked pnpm 11.25.0 package directory containing package.json and bin/pnpm.mjs. Supply only that directory as the named build context. The dependency step needs the official npm registry and a local Node 24 base image. Obtain approval before any downloads. Rebuild this layer whenever the root or sync-server manifests, workspace or lockfile change.

```powershell
docker build --build-context "pnpm-tool=$tool" -f Dockerfile.dependencies -t syncroom-root-deps:node24 .
if ($LASTEXITCODE) { exit $LASTEXITCODE }
pnpm test:docker
if ($LASTEXITCODE) { exit $LASTEXITCODE }
```

The verification image uses a disposable SQLite volume. The application build and container run without external networking. A host loopback relay lets Playwright drive the container. The restart check reads saved content after a fresh sign-in.
