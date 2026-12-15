# Devnet remaining workstreams implementation plan

> **For agentic workers:** Use superpowers:subagent-driven-development or superpowers:executing-plans. Complete each task with behavioral tests and independent review.

**Goal:** Complete C5 and W1–W8 against the selected Devnet custody runtime, obtain genuine Devnet acceptance, then advance Mainnet.

**Architecture:** Extend the existing typed private preparations, native proofs, durable originals and public/browser composition. The first implementation wave used isolated `18fb2411` branches. New work uses the coordinator's latest checked revision (`b2ee0de0` at this update); the coordinator integrates overlapping runtime/source changes sequentially. W9 is finished and excluded from further work.

**Tech stack:** Existing Node ESM, Solana native programs and SDK, PostgreSQL, browser/Vite fixtures, Docker and existing host compiler. Prefer current project APIs and consult current primary documentation before using new APIs.

**Spec:** `docs/remaining-tasks-parallel-handoff-2026-12-15.md`, `config/devnet-live-acceptance-2026-12-15.json`, and the user's instruction to continue Devnet first with multiple subagents.

## Global constraints

- Preserve pending originals, sealed identity proofs, quarantine and all existing work. Missing data remains unknown.
- No Mainnet activation, deployment or funds. Devnet live changes require the concrete reviewed owner/operator scope; local engineering continues independently.
- Do not read wallet key bytes or fabricate owner/X/admin/provider/cohort approval or acceptance.
- No broad suite repeats without new affected-source justification. Tests must prove behavior, original recovery and refusal cases rather than mirror implementation.
- The verified image remains tied to 18fb2411. Included runtime changes require a new image and qualification; do not reuse its proof for different source.
- Coordinator owns shared source-admission/runtime/startup/inventory integration. Agents may propose those changes in isolated patches but must report exact files before modifying them.
- Four active slots maximum, including coordinator. Finish/review/integrate a lane before assigning its next independent task.

## Review focus

- Rejected or expired wallet approvals must not fund, sign or dispatch anything.
- Accepted or uncertain sends retain exact message/signature/wire and never become replaceable new obligations.
- Token decimals/program/ATA/rent and creator/community amounts must remain distinct and exact.
- Identity changes, redirected beneficiaries and copied preparations refuse before authority use.
- Restart/partial delivery must expose pending state and reconcile finalized originals rather than fabricate success.

## First wave (historical task breakdown; current status below)

### Task 1 — W1 paired launch and claim composition

Files: paired service/transport modules, `server/routes/pair-launch.mjs`, `server/routes/paired-token-claims.mjs`, relevant paired browser entry/preparation modules and focused tests. Coordinate source/runtime and launch-submit files.

- [ ] Reproduce the selected-entry and stored-intent integration gaps against current code.
- [ ] Specify exact preparation/source/identity interfaces from actual existing modules; report shared-file ownership first.
- [ ] Implement the smallest coherent selected paired flow with native accounting, signature order and original-only recovery; leave unsupported paths explicitly refused.
- [ ] Run focused positive/negative/restart tests, report any remaining paired subflows honestly, and provide a reviewable commit/patch.

### Task 2 — W2 developer buy, escrow and release

Files: Standard transaction/creator policy/setup eligibility/publication, developer native/preparation modules and their tests. These overlap shared C5 interfaces; implement only in isolation and report exact paths first.

- [ ] Reproduce nonzero developer-buy refusal and missing release preparation/admission.
- [ ] Bind signed developer amount, original beneficiary and lock duration using existing native developer-lock verification.
- [ ] Carry finalized escrow through setup/publication and typed release preparation, preserving independent community reserve accounting.
- [ ] Test early release, wrong beneficiary, duplicates, wallet rejection, accepted-send ambiguity and restart; deliver code and exact focused evidence.

### Task 3 — W3 migration, delivery and claims

Files: existing community migration/archive/root/claim modules and focused tests; new narrow adapters where needed. Shared custody admission/runtime changes remain proposals for coordinator integration.

- [ ] Trace a real selected-runtime migration/claim path and reproduce concrete missing composition.
- [ ] Implement native-backed migration/setup/delivery/claim composition with original root/recipient/eligibility proofs and immutable originals.
- [ ] Verify partial delivery, ineligible/duplicate claims, expiration, rent/fees and restart; do not substitute QA data for genuine eligibility acceptance.

### Task 4 — C5 persistent public metadata and host readiness (coordinator)

Files: focused `scripts/funded-vip-devnet/` host helpers or narrowly scoped new metadata tools, tests and public evidence; no W9 files or tasks.

- [ ] Establish actual Devnet tunnel forwarding from safe read-only configuration facts; never inspect token bytes or modify unrelated Mainnet ingress.
- [ ] Prepare durable exact per-mint metadata/image publication independent of the candidate database, with MIME/hash/GET/HEAD and restart/rollback checks.
- [ ] Prepare actual signer mount/identity, isolated SQL-role, configuration-pin, restore and conservative liability qualification plus bounded concrete canary plan.
- [ ] Execute authorized live steps only after concrete reviewable scope and actual necessary owner approval; record real receipts and recovery evidence.

## Subsequent wave queue

- [ ] W4: agency/platform buyback and genuine promotion delivery; preserve native billing vs provider acceptance distinction.
- [ ] W5: holder/Daily eligibility and conservation plus authentic 1,000-recipient scale plan.
- [ ] W6: bounded historical pagination/native joins, trading/Quick Buy and purchase-call original reconciliation.
- [ ] W7: real wallet/X/admin flows; implement reproducible engineering gaps independently of unavailable owner sessions.
- [ ] W8: isolated pending-original backup/restore/rotation/endurance, no live-ledger reset.
- [ ] Integrate/review lanes, refresh affected inventories, run justified combined checks and rebuild changed candidate.
- [ ] Finish genuine Devnet acceptance before Mainnet integration/live acceptance work.

## Current execution checkpoint

At b2ee0de0, paired creator/referral public/browser claims, token-program rent accounting, original recovery and prefunded ATA verification are integrated. Fresh paired launch and X are distinct remaining tasks. W2 developer and W3 community engineering are integrated and scoped native checks passed; genuine owner/migration acceptance remains open. C5 static metadata tools and ingress discovery are complete locally; no host publication has occurred. W4 private paid launch is in isolated composition review with a post-lock consent expiry fix and fresh-process stored-consent recovery pending. Other W4–W8 acceptance and scale/physical restore work remain as listed in the handoff. W9 remains stopped.

Current unit layer:429 actual/424 required passed. Source layer:4/4 passed. New paired rent native:6 actual/2 required passed, all cleanup confirmed, synthetic bank only. Maintained inventories:422 security files/2704 required titles;39 native files/166 required titles. These are separate scoped results; a final integrated full-layer run and new candidate image qualification remain pending.
