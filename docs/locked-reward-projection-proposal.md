The normal-worker scale gate remains open. The exact e257 workload timed out after 180 seconds, with 768 of 1,001 injected fresh outcomes last reported. Repeated whole-ledger work remains material. A controlled component experiment made five identical locked reads of the public 8.4 MB fixture: ordinary callbacks caused 42,225,115 candidate bytes to be encoded; the existing unchanged hint avoided those encodings. Both returned identical projections and preserved the file bytes and inode. This is not completed worker throughput or financial acceptance.

Automatic approval review rejected the proposed production wiring because it crossed financial scheduler, expiry, cycle-commit and signature-backfill flows without enough cross-flow validation. None of that wiring was applied. The prepared helper remains exclusively in `tests/readiness/reward-locked-projection-fixture.mjs`, imported only by its test.

The concrete proposed change replaces only these nine synchronous read-only callbacks with the tested helper. Each still runs under the existing exclusive transaction lock; the result is detached before returning the existing unchanged hint. Bootstrap/version migration, queueing, cleanup and directory fences remain responsibilities of the unchanged store.

| File | Read-only selections proposed for replacement |
| --- | --- |
| `server/reward-scheduler.mjs` | `prepare` transaction fallback; enabled capture configurations; capture-due boolean; holder exclusion configuration; due distribution plans; public status rows |
| `server/reward-cycle-expiry.mjs` | Discovery of eligible saved/fresh expiry rows |
| `server/reward-cycle-commit.mjs` | Discovery of prepared cycles awaiting commitment |
| `server/reward-signature-backfill.mjs` | Discovery of paid records lacking signatures |

No mutation callback, signed intent, proof verifier, custody path, readiness rule, financial amount, reservation, retry policy or admission limit is part of this proposal. Synchronous selectors must remain pure; the unchanged hint must never be returned by a mutating callback. Retain the existing store's mandatory publication on bootstrap and migration, including errors after publication.

Local Windows Node 24.22.3 tests pass 7/7: detached equal results with no version-2 ledger encoding, missing-file bootstrap, version-one migration, competing writer ordering, falsey results/selector errors, unacknowledged publication and refusal of asynchronous selectors. These helper tests do not establish correctness of the nine production call sites or Linux durability.

If approved, apply the wiring in a narrow staged change, verify actual discovery outputs and affected scheduler/expiry/commit/backfill regressions, retain required financial proof coverage, then repeat the fixed Linux worker workload. Approval of this source change does not authorize funding, signing, deployment, activation or increasing the 1,000-holder cap.
