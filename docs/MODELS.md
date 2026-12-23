# Quint comparison

From the repository root with the locked dependencies installed, run `pnpm test:model`. It runs the following six positive checks. Each uses Quint's TypeScript interpreter with a maximum of 1,000 sampled traces and 30 steps per trace. Each reported no violation. The combined command exited 0. This is bounded randomized exploration, not exhaustive verification.

```powershell
foreach ($model in 'room','outbox','permissions','migration','invite_policy','ack_compare') {
  $property = if ($model -eq 'ack_compare') { 'invariant' } else { 'safety' }
  .\node_modules\.bin\quint.cmd run "scripts/$model.qnt" --backend=typescript --invariant=$property --max-samples=1000 --max-steps=30 --verbosity=1
  if ($LASTEXITCODE -ne 0) { throw "Unexpected failure in $model" }
}
```

## Expected failure, run separately

```powershell
.\node_modules\.bin\quint.cmd run scripts/ack_compare.qnt --backend=typescript --invariant=legacyInvariant --max-samples=1000 --max-steps=30 --seed=0x1a4f5fe53e89c9 --verbosity=2
$LASTEXITCODE
```

The seeded run exited **1** and printed **[violation] Found an issue** for **legacyInvariant**. State 2 acknowledges A's edit 0. In state 4 the old replacement store contains only edit 1. The merge store contains 0 and 1. Treat a parse error, missing executable or any other failure as unexpected. The earlier draft tested for an edit in a peer's memory before it had replaced the stored edit. The corrected property requires an acknowledged edit to actually be absent from storage.

| Model | Checked behavior and limits |
| --- | --- |
| room | Two update sets, offline exchange and revocation. No real Yjs encoding or database scheduling. |
| outbox | Up to four edits and one outstanding batch. Lost responses and retries preserve acknowledged items. |
| ack_compare | A write can commit without a response, leaving A pending until receipt. Compares whole-snapshot replacement with update-set union. The counterexample applies to the old replacement design, not every legacy release. Later append logs have different semantics. |
| permissions | Owner-only transitions among editor, viewer and removed, with writes checked against the preceding role. No in-flight transaction model. |
| invite_policy | A verified account must match before acceptance. Acceptance and revocation exclude one another. The bearer path illustrates a weaker policy. Time, token secrecy and SQL races are outside the model. |
| migration | Approval precedes copying. Cutover requires equal sets. Rollback preserves source data. Role mapping, text conversion, locks and offline edits are exercised in PostgreSQL fixtures separately. |

Run `.\node_modules\.bin\quint.cmd test scripts/ack_compare.qnt --backend=typescript --match=lostResponseTest` from the repository root. Operation 1 commits A with a lost response in the same transition and leaves it pending. Operation 2 writes B. Operation 0 retries A and acknowledges it with both records retained. This deterministic trace is distinct from randomized safety checks and the HTTP process-kill test. It does not prove eventual network delivery.

The first relocated run used seeds 0x16e91cdd31f0c3, 0x11a55d6707824, 0x1921f02dc79b6e, 0x1ae0b45b0a5d6a, 0x18c279fa5261c4 and 0x1f317e6398c7cc respectively in the command loop above. The final rerun used 0x1b491e40b67d4f, 0x191ba938c9097d, 0x5bac59f24e2ae, 0xce393474aefe5, 0x1579a9220d35fb and 0x190f848655be36. Append --seed=VALUE to reproduce each sample.

The initial local models had expression grouping errors during refinement. These failed typechecking and were fixed before the six positive runs. Only the separate legacy counterexample is an intended failure.

## Fixed seed for the revised acknowledgement property

```powershell
.\node_modules\.bin\quint.cmd run scripts/ack_compare.qnt --backend=typescript --invariant=invariant --max-samples=1000 --max-steps=30 --seed=0x190f848655be36 --verbosity=1
if ($LASTEXITCODE) { exit $LASTEXITCODE }
.\node_modules\.bin\quint.cmd test scripts/ack_compare.qnt --backend=typescript --match=lostResponseTest
if ($LASTEXITCODE) { exit $LASTEXITCODE }
```

Both commands exited 0 in the main worktree. The expected negative run above is separate.
