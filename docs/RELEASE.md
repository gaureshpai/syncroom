# Release and rollback checklist

## Before deployment

1. Verify the target commit, deployment branch, automatic deployment rules, aliases, DNS and TLS. A push to the production branch may start a build immediately. Record the previous artifact and configuration privately.
2. Confirm the [site mode](../README.md#site-modes) and review environment scopes. Use isolated resources for previews. Never expose service keys or mail credentials to browsers or untrusted builds. Rotate exposed credentials through the provider before use.
3. For [legacy deployments](ROLLOUT.md), verify the schema, Realtime policies and authenticated update readiness. For the [hosted editor](HOSTED.md), verify both public and server origins, confirmed identities, private Storage, RPC grants and the write fence. Keep invitation delivery disabled until sender and abuse controls are verified.
4. Back up database state and file contents, verify an isolated restore and [reconcile devices](RECONCILIATION.md) across all origins. Drain writers before a [migration](MIGRATION.md). Preserve access to old browser profiles for draft recovery. Stop on missing evidence or schema drift.

## Google branding and audience

1. Verify control of the registrable domain in Search Console and configure the authorized domain in Google Branding.
2. Obtain operator approval of legal identity, support and deletion contact, actual processors, Google data uses, retention including history and backups, deletion process, data protection and terms. Replace draft labels only after review. Review Google API Services User Data Policy compliance. Stage reviewed information pages separately from access expansion. Verify anonymous HTTPS 200, content, links and branding on the verified host before entering its /about homepage, /privacy and /terms paths. If domain verification for the hosted callback is required, stop for a supported verified custom Auth domain and new redirect review.
3. Verify the support contact, audience, saved scopes, exact origins and both redirect steps in [hosted setup](HOSTED.md). Test with consenting accounts before publishing. Confirm identity linkage, cancellation, session refresh and logout. Complete any required provider review before opening access.

## Activation and recovery

- Run [the checks](OPERATIONS.md#run-the-checks) against the exact release. Use synthetic accounts in an isolated environment for concurrent edits, revocation, offline recovery and reload.
- During maintenance verify the selected launch path before enabling hosted writes. Check the canonical origin, health endpoint, sign-in and authorized document access. A successful health check alone cannot verify OAuth, file policies or durable edits.
- On failure, stop traffic and writers, preserve both stores and queued edits, and identify any accepted writes. Restore the prior application only if its schema and write permissions remain compatible. Follow the [migration rollback conditions](MIGRATION.md) for converted rooms. Never apply a conversion rollback to a fresh start.
- After new writes, keep legacy writes fenced until reconciliation is complete. Rolling back a build cannot recover database changes, browser drafts or uploaded objects.
