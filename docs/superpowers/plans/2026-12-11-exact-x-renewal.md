# Exact Devnet X approval renewal

> Execute inline with test-driven development and an independent final code review.

**Goal:** Finish and merge the already owner-authorized one-use renewal of the three Bk funding credits totaling 812,818 lamports. The retained expired wallet approval stays archived; a fresh fee preview and new personal wallet approval are required.

**Design:** The committed manifest pins the Devnet wallet, mint, context, original request/message/wire hashes and all three immutable source records. Renewal must prove the actual old blockhash expired, the old transaction and signature absent, and the withdrawal absent using fresh compatible observations. An atomic store comparison preserves the original and installs one unsigned draft. The ordinary signing, transport and receipt verification remain responsible for subsequent execution. All other claims and Mainnet retain their existing behavior.

**Authorization:** `docs/evidence/devnet-exact-x-renewal-owner-authorization-2026-12-11.json` and the user's instruction to finish, test and merge. No live preparation, signing, submission or deployment is part of this task.

**Files:** renewal module and prefunding integration; exact Devnet admission configuration; renewal fixture/regressions; security inventory; this plan and the owner authorization record.

## Implementation
- [x] Review the existing draft and its real outer-fee/session/store integration.
- [x] Reproduce any gaps with failing tests, then implement focused corrections: atomically compare all selected outer-claim originals and exercise real reader forwarding in the fixture.
- [x] Cover expired/fresh requests, archive preservation, replay/tampering, one-use CAS, competing requests, changes during proof, default production admission, JSONB/restart and absence-proof failures.
- [x] Register every renewal regression in the mandatory security inventory.

## Verification and merge
- [x] Run the renewal, prefunding, transport and source/outer-fee regressions.
- [x] Run the complete root suite without shared Vite cache concurrency, security inventory, source checks and production build.
- [x] Address independent review findings, commit and merge to main; preserve unrelated local artifacts and edits.

Focused validation passed 64 claim/transport cases and the standalone real PostgreSQL concurrency/restart case (isolated Docker, network disabled, no production credentials). Independent follow-up review found the reported atomicity gap resolved and no remaining important issue. CCE index/savings commands are unavailable on this host.

Final validation: 1,429/1,429 serial root cases; 18/18 mandatory renewal cases; syntax, source/CSS budgets and production build passed. Hosted CI for runtime commit `e88bc54b` passed 1,535/1,535 security cases and all 1,471 required cases, plus application/native custody/readiness and Docker-image checks. Evidence: `docs/evidence/x-approval-renewal-validation-2026-12-11.json`.

**Evidence limits:** Offline fixtures establish implementation behavior; they do not establish a real approval, fee charge, funding or payout. The owner still needs to approve the renewed request after a separate deployment.
