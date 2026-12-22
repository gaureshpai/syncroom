# Offline device reconciliation readiness

Run the isolated CLI fixture checks with:

```sh
node scripts/reconcile-devices.mjs --self-test
```

Pause editing and keep every tab open. In the candidate editor use **File → Offline recovery**, enter a distinct device label per browser profile and export the report. Save a private text copy from every tab, especially when storage has failed. These files can contain unsaved content. Keep them outside source control. Do not sign out or clear storage.

Independently confirm the account ID, exact origin, backend (sqlite or supabase), room ID and expected device inventory. Example expected.json with synthetic identifiers

```json
{"account":"account-id","origin":"http://127.0.0.1:3300","backend":"sqlite","roomId":"room-id","deviceIds":["phone","laptop"]}
```

From the repository root supply the expected file first, followed by the downloads for that scope

```sh
node scripts/reconcile-devices.mjs -- expected.json syncroom-device-phone.json syncroom-device-laptop.json
```

A v1 report carries the scope and a devices array. Each device lists its label, client, pending state and local records. Explicit none is valid. Unknown state blocks reconciliation. The CLI checks keys and encoded Yjs updates but cannot validate missing dependencies against the server document. The expected file supplies the confirmed account, origin, backend, and room mapping. The command reports `ready-for-manual-merge` only when the evidence is complete and matches. It never imports, merges, or deletes updates. Missing devices, mismatched scope, duplicate keys or malformed updates exits with status 2 and `blocked`.

## Coverage and limits

This CLI checks supplied evidence only. It cannot enumerate devices, browser profiles, origins, memory-only tabs, browser storage evicted by the browser, or records that were never exported. A ready result therefore means the listed records can proceed to an authorized manual merge. It does not mean every outstanding edit has been found or that a merge is safe without reviewing document content.

The editor stores each locally queued update under a per-user, per-room, per-client key in browser local storage. The dashboard can flag records visible to the active account and backend in the current browser. The server has no inventory of other devices' browser outboxes. Before redirecting users or clearing a legacy origin, operators must collect reports from each known profile and preserve the original text export. If an old device is missing, migration readiness remains unverified.

Existing migration rehearsal coverage verifies database snapshots, append history, role mappings, transactional rollback, stale writers, and converted Yjs content in a disposable fixture. It does not discover user device outboxes or establish that all old-origin edits were acknowledged. Keep those checks separate from this device evidence assessment.
