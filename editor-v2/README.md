# Syncroom editor candidate

This is a separate application under `editor-v2/`. The deployed site uses the parent application. No existing account, room or queued edit moves automatically. Run all commands below from this directory.

[User guide](docs/GUIDE.md) · [Local walkthrough](docs/Syncroom-demo.webm) · [Architecture](ARCHITECTURE.md) · [Release gates](docs/RELEASE.md) · [Operations](OPERATIONS.md)

[Supabase setup and architecture](docs/HOSTED.md) · [Migration and rollback](docs/MIGRATION.md) · [Integrated test results](docs/VERIFICATION.md)

The following sections describe the default standalone mode. For the optional Supabase backend and the latest verification, see the linked guides above.

A standalone collaborative word processor. One Next.js process hosts the UI and API. Node's SQLite module stores accounts, room permissions and Yjs documents on the same machine. No external accounts, email provider, hosted database or separate sync daemon are required.

## Run locally

Use Node 24 and pnpm 11. From this directory run

```sh
pnpm install
pnpm dev --hostname 127.0.0.1
```

Open http://127.0.0.1:3000. For a production build run `pnpm build` and `pnpm start --hostname 127.0.0.1`. A healthy instance returns SQLite status at `/api/health`.

1. Create a local account with a name, email and password. Email is an unverified identifier. Use a unique password. There is no email recovery.
2. Choose **New document**. Leave the room password empty for invitation-only access. A room ID plus its password grants editing access to new members.
3. Open **Share** and choose Viewer or Editor. Each link expires after 24 hours and is consumed on successful redemption. Send links privately. For local testing, open the link in a second browser profile and create a different account.
4. Write, select text to format or quote in a comment, and check **Saved** before switching devices. The owner controls access. Viewers can read and copy content. Revocation stops future server access and cannot recall copies.
5. For collaboration across devices, all clients need the same trusted host and persistent disk. Use HTTPS beyond loopback. Do not expose this development configuration on the public internet.

## Data and operations

The default file is `.data/syncroom.sqlite`. Set `SYNCROOM_DB` to choose another file. Stop the server and back up the entire directory, including any WAL and SHM files, before moving or restoring it. Protect backups and local browser profiles as document data. Use one persistent host. Ephemeral and replicated serverless filesystems can lose or split state.

Original Supabase accounts, tables, environment files and legacy sync-server storage are separate. This app does not read, migrate or delete them. Existing hosted documents will not appear automatically. Keep an independent backup before any future import. The old SQL, sync-server and Render files are retained as historical references. Do not start that server for this version.

## Verify collaboration

After `pnpm build`, run `pnpm browsers:install` and `pnpm test:devices` for the project-managed browser suite. On an interactive Windows desktop with Google Chrome, Microsoft Edge and Brave installed, `pnpm test:desktop` runs the same workflow in three visible browser processes. Both tests create their own server, database and accounts. See [test instructions](OPERATIONS.md#run-the-checks) and [browser results](YJS_SETUP.md#browser-interoperability).

## Documentation

- [Technical architecture](ARCHITECTURE.md) covers the data flow, request contract, permissions, storage and limits.
- [Operations and recovery](OPERATIONS.md) covers startup, health checks, save failures, backups, restores and test commands.
- [Audit and validation](YJS_SETUP.md) records the original implementation, backup and restore drills, measured load, browser interoperability and remaining gaps.

For hosted password resets and opt-in invitation delivery see [hosted operations](docs/HOSTED.md). Before changing origins follow the [offline device checklist](docs/RECONCILIATION.md).
