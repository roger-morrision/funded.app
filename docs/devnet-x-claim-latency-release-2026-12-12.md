# Devnet X claim latency release

Deployed and verified on 12 December 2026. X batch claim polling now follows the exact approved phase instead of falling back to an older preparation. Repeated finalized transaction payloads are reused within one execute operation, and the existing progress dialog shows the actual preparation, wallet approval and verification phase.

- PR: [#54](https://github.com/roger-morrision/funded.app/pull/54), merged as `3e7f460cd44d414f73fd147a01d75db8f9e56d9e`.
- Deployed source: `5748722a473163dc806af34b0ca8d91936617f32`; its complete Git tree equals the merge commit's tree.
- Image: `sha256:976769a34d7d8dda1be0226cf21af7a2f950cdd974215fc0b97facb51f664147`.
- Final runtime observation: `2026-12-12T02:46:05Z`, nine running services, eight configured healthy checks and zero restarts.

## Claim behavior

Authenticated status requests observe an existing job using its original mint, X user, receiving wallet, deployment and optional approval ID. They carry no signed transaction bytes and cannot admit, start, resume, sign or submit a financial operation. Authorized delivery acknowledges only the observed result. Revoked execute waiters cannot receive or consume an authorized owner's receipt. Expired preparations remain bound to original-only recovery.

The payload memo is bounded and local to one execute operation. It retains only successful explicit-finalized transaction responses and gives each consumer an independent SDK-compatible snapshot. Signature status, deployment and account reads, wallet/X sessions, eligibility, balances, fees, simulation and final payout verification remain fresh. Proof-specific connections retain their abortable fetch and deadline, including through the production default connection factory.

The dialog shows the known phase and the actual wallet prompt stage. It advances to payout finality only after a validated paid receipt. Pending status remains pending, and existing prepared, approved, signed or pending claims retain their original receiving-wallet bindings.

## Evidence

- [Full CI](https://github.com/roger-morrision/funded.app/actions/runs/48919907756) passed 1,632 security cases and all 1,548 required cases, with no failures, skips or todos. Application, native Linux custody/runtime identity, readiness, build/manifest and container checks passed.
- Root's final integrated run passed 129 cases. Independent follow-up review passed five regressions and found no remaining release blockers after the four initial review findings were fixed.
- Actual offline one- and two-source six-phase dispatcher journeys reduced finalized transaction payload reads from 30 to 12. Signature status reads remained 30, readiness checks remained 19, and authority signing and sends remained six each. This is a measured RPC-count reduction, not a live wall-clock claim or owner payout acceptance.
- Populated progress browser fixtures passed at 320, 390, 900 and 1280 pixels with the existing framing and touch targets, without horizontal overflow.
- The staged release verified 2,992 Git blobs; the isolated image verified 1,050 included runtime source files with networking disabled and no credentials mounted. The clean build manifest recorded 235 assets and 1,126 source files.
- Six live public page checks passed across desktop/mobile Rewards, Explore and Portfolio. Four public endpoints returned HTTP 200, the public build ID and browser digest matched the running image, and Mainnet and the server-held test wallet were disabled in the public Devnet settings. An unauthenticated exact X status POST returned 401.
- Mainnet's seven physical container identities and four retained Devnet infrastructure identities were unchanged. All three retained owner approval rows had identical hashes before and after deployment.
- The first bounded health observation ended while the fee collector was starting after the normal application shutdown window. A later read-only check verified its actual progress and all service health checks. No restart or health-check bypass was used.

Private local evidence is retained under `C:/Users/TuanTran/.codex/task-evidence/x-claim-latency-20261212/5748722a` and in the linked worktree. No Mainnet runtime, configuration, database or financial action was performed. Historical QA funding and the 17 completed Daily payouts were not repeated.

## Remaining owner action

Refresh Rewards on Devnet. For the saved pending claim, check that same claim while connected to its original receiving wallet and signed in to the owning X account. Complete any wallet approval the app requests. Only that owner-driven live flow can establish the actual payout and elapsed time.

Moving a previously approved or pending claim to a different wallet still requires the separate retirement/migration policy decision. This release does not reset, replace or replay the saved approval.
