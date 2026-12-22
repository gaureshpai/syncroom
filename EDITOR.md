# Syncroom word editor

Open the existing site at / after selecting editor mode. Run every command from the repository root. No account, room or queued edit moves automatically.

[User guide](docs/GUIDE.md) · [Local walkthrough](docs/Syncroom-demo.webm) · [Architecture](ARCHITECTURE.md) · [Release gates](docs/RELEASE.md) · [Operations](OPERATIONS.md)

[Supabase setup and architecture](docs/HOSTED.md) · [Migration and rollback](docs/MIGRATION.md) · [Earlier test results and current commands](docs/VERIFICATION.md)

This guide covers the editor with SQLite. The site starts in legacy mode unless you select the editor explicitly. See [site modes](README.md#site-modes) before starting.

A standalone collaborative word processor. One Next.js process hosts the UI and API. Node's SQLite module stores accounts, room permissions and Yjs documents on the same machine. No external accounts, email provider, hosted database or separate sync daemon are required.

## Run locally

Use Node 24 and pnpm 11.25.0 in a fresh PowerShell session with no production settings. Install dependencies only when authorized. This example prints a new disposable database path. To resume that database later, reuse the printed path instead of generating another.

```powershell
pnpm install
$env:SYNCROOM_SITE_MODE = "editor"
$env:SYNCROOM_BACKEND = "sqlite"
$env:SYNCROOM_DB = Join-Path $env:TEMP ("syncroom-" + [guid]::NewGuid() + ".sqlite")
Write-Output $env:SYNCROOM_DB
pnpm dev --hostname 127.0.0.1
```

Open http://127.0.0.1:3000. For a production build run `pnpm build` and `pnpm start --hostname 127.0.0.1`. A healthy instance returns SQLite status at `/api/health`.

1. Create a local account with a name, email and password. Email is an unverified identifier. Use a unique password. There is no email recovery.
2. Choose **New document**. Leave the room password empty for invitation-only access. A room ID plus its password grants editing access to new members.
3. Open **Share** and choose Viewer or Editor. Each link expires after 24 hours and is consumed on successful redemption. Send links privately. For local testing, open the link in a second browser profile and create a different account.
4. Write, select text to format or quote in a comment, and check **Saved** before switching devices. The owner controls access. Viewers can read and copy content. Revocation stops future server access and cannot recall copies.
5. For collaboration across devices, all clients need the same trusted host and persistent disk. Use HTTPS beyond loopback. Do not expose this development configuration on the public internet.

## Data and operations

Set `SYNCROOM_DB` to a private absolute path. There is no implicit site database. Stop the server and back up the entire directory, including any WAL and SHM files, before moving or restoring it. Protect backups and local browser profiles as document data. Use one persistent host. Ephemeral and replicated serverless filesystems can lose or split state.

Original Supabase accounts, tables, environment files and legacy sync-server storage are separate. This app does not read, migrate or delete them. Existing hosted documents will not appear automatically. Keep an independent backup before any future import. Legacy mode retains its original APIs. The editor does not require the separate WebSocket process.

## Verify collaboration

After `pnpm build`, use the matching installed browser engines and run `pnpm test:devices` for the project-managed browser suite. On an interactive Windows desktop with Google Chrome, Microsoft Edge and Brave installed, `pnpm test:desktop` runs the same workflow in three visible browser processes. Both tests create their own server, database and accounts. See [test instructions](OPERATIONS.md#run-the-checks) and [browser results](EDITOR_SYNC.md#browser-interoperability).

## Documentation

- [Technical architecture](ARCHITECTURE.md) covers the data flow, request contract, permissions, storage and limits.
- [Operations and recovery](OPERATIONS.md) covers startup, health checks, save failures, backups, restores and test commands.
- [Audit and validation](EDITOR_SYNC.md) records the original implementation, backup and restore drills, measured load, browser interoperability and remaining gaps.

For hosted password resets and opt-in invitation delivery see [hosted operations](docs/HOSTED.md). Before changing origins follow the [offline device checklist](docs/RECONCILIATION.md).
