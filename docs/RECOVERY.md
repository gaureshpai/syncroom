# Recovery and capacity

## Keep offline edits recoverable

A queue can contain valid Yjs bytes that depend on an earlier missing edit. Syncroom checks the batch against a copy of the current document before replay. A missing dependency holds the batch on this device. Preserve the browser profile, reconnect the original writer, verify that it saved and reopen the room. Do not clear storage or sign into a different account to recover another user's draft. If storage fills, keep the tab open, export text, and wait for a verified save. A later edit retries the missing in-memory prefix first.

An old hostname cannot transfer its browser storage automatically. Check each old device and open tab. Export text and use **Compare draft** on the canonical site. Preserve the old profile for assisted recovery if no readable tab remains. The warning never forwards local edits.

At 80% of the encoded document limit a warning recommends exporting and continuing in a new document. A single large paste can still cross the limit. Keep the original open and download your edits after a rejection. Hosted Vercel snapshots are limited to 3,000,000 bytes and other snapshots to 8,000,000. These are encoded sizes including collaboration data. Deleting visible text may not reduce them.

## SQLite checkpoint

Use Node 24 from the project root. Choose an existing source file and a **new** directory on a private, encrypted, non-synced volume. Budget space for multiple database copies. A maintenance window prevents writes after the checkpoint from being missed during a switch.

```sh
node scripts/sqlite-checkpoint.mjs /private/source.sqlite /private/new-checkpoint
```

The SQLite backup API takes a consistent snapshot including committed WAL data. The utility compresses it, decompresses it independently, compares hashes and checks integrity, foreign keys and Yjs replay. It also builds compact.sqlite with one exact baseline per room on a separate copy. Preserve snapshot.sqlite.gz and its printed SHA-256 separately. The archive includes private account and session data. Compression does not encrypt it.

Never replace the original automatically. Start the compact copy on an isolated loopback process, verify rooms, versions, permissions and a new save, then stop the rehearsal. For actual recovery use a fresh validated copy. Retain the original history. An untouched room has no update log until its first edit. Verification accepts that case only when the entire Yjs state matches the initial empty paragraph. The compact copy adds a baseline without changing the source. Stop on any mismatch, missing edit history or writes after the checkpoint. A failed run can leave partial files. Use a different new directory for a retry.

## Hosted restore comparison

1. Freeze all writers including other deployments and Storage uploads. Obtain a protected database backup and separate copies of **all** bucket objects. Restore into an isolated project using the provider's supported procedure. Keep traffic blocked.
2. With authorized read access, run [the inventory query](../supabase/restore-inventory.sql) once against each frozen database. Save the single result column in query order as UTF-8 inventory.jsonl, one raw JSON array per line, without headings or CSV quoting. Use an untruncated export. Keep both inventories private.
3. Place each independent bucket export under its own objects directory alongside its inventory. Preserve the room directory and object key exactly. Run the comparison locally.

```sh
node scripts/compare-restore.mjs /private/source-export /private/restored-export
```

A mismatch, invalid path, missing object, unsafe bucket or incomplete inventory stops verification. Review orphan counts privately against deleted rooms, in-flight uploads, retention policy and backups. Never automatically delete unmatched files. Preserve both copies and investigate discrepancies before enabling writes.

The comparison covers account IDs and confirmed email fingerprints, rooms, membership, version snapshots, update history and listed attachment bytes. It cannot establish credential validity, all provider settings, legacy table parity, completeness of the original capture or the ability to sign in. Check those independently. Hosted update history remains append-only. Do not truncate it or run the SQLite compactor on Supabase. Monitor storage growth and rehearse retention changes on a separate restore.

## Non-container checks

After a clean build run `pnpm test:editor`, `pnpm test:live`, `pnpm test:restore` and `pnpm test:load`. The hosted suite uses local PGlite with simulated provider interfaces. The restore comparison test uses synthetic inventories and objects. These tests do not prove a production restore.
