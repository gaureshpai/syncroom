# Syncroom

Syncroom is a collaborative word editor built with Next.js and Yjs. Write together, comment, share documents by role, and save named versions. The editor queues offline edits in the current browser and retries when it reconnects.

[Live site](https://syncroom.gauresh.dev) · [User guide](docs/GUIDE.md) · [Demo video](docs/Syncroom-demo.webm) · [Architecture](docs/ARCHITECTURE.md) · [Operations](docs/OPERATIONS.md)

## Run locally

Use Node.js 24 and pnpm 11.25.0. Start from a clean checkout without hosted environment settings. This PowerShell example creates a local SQLite database on first use. Reuse the same path to keep your documents.

```powershell
pnpm install
$env:SYNCROOM_SITE_MODE = "editor"
$env:SYNCROOM_BACKEND = "sqlite"
$env:SYNCROOM_DB = Join-Path $HOME "syncroom.sqlite"
pnpm dev --hostname 127.0.0.1
```

Open [Syncroom on loopback](http://127.0.0.1:3000) and create a local account. Keep the database outside the repository and back it up before upgrades. See [local setup](docs/EDITOR.md#run-locally) for a disposable example.

## Site modes

The server selects one mode for the entire site at `/`. Starting the app never migrates accounts, rooms or drafts.

| Mode | Configuration | Storage and identity |
| --- | --- | --- |
| [Local editor](docs/EDITOR.md) | Select editor mode and SQLite as shown above. Leave the cutover flag unset. | Local accounts and documents on one host. |
| [Hosted editor](docs/HOSTED.md) | Select editor mode and Supabase. Confirm cutover only after verifying the database write fence. | Supabase Auth, Postgres and private Storage. |
| [Legacy rooms](docs/YJS_SETUP.md) | Default when site mode and cutover are unset. Requires legacy Supabase configuration. | Supabase Auth, Realtime and persisted Y.Text updates. |

Before changing modes, [reconcile pending edits](docs/RECONCILIATION.md), [rehearse migration](docs/MIGRATION.md) and review the [release and rollback checklist](docs/RELEASE.md). Keep server keys out of browser bundles, source control and logs.

## Verification commands

```bash
pnpm check        # TypeScript
pnpm lint         # Biome linter
pnpm format:check # Biome formatter validation
pnpm test         # Executable unit and PostgreSQL regression tests
pnpm build        # Production build
```

Run `pnpm test:e2e` for legacy browser coverage, `pnpm test:editor` for editor browser coverage, including a 1,000-page upload, and `pnpm test:editor-unit` for editor regressions. After building, use `pnpm test:hosted` and `pnpm test:cutover` with disposable PostgreSQL fixtures. See [operations](docs/OPERATIONS.md#run-the-checks) for prerequisites.

Run browser tests in a disposable checkout. The legacy test server rebuilds `.next` with fixture settings. Rebuild with the intended environment before serving users.
