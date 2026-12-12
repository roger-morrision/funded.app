# X Claim Latency Implementation Plan

> **For agentic workers:** REQUIRED SUB-SKILL: Use superpowers:subagent-driven-development or superpowers:executing-plans to implement this plan task-by-task. Steps use checkbox (`- [x]`) syntax for tracking.

**Goal:** Stop stale-attempt polling and remove duplicate finalized transaction reads while showing the actual waiting phase.
**Architecture:** Authenticated status-only job observation, a bounded execute-operation payload memo, and explicit client progress events. Mutable authorization and native proof checks stay fresh.
**Tech Stack:** Existing Node/Solana SDK, browser request wrappers, native/offline fixtures; no dependencies.
**Spec:** ../specs/2026-12-12-x-claim-latency-design.md

## Global Constraints

- Devnet deployment only; no Mainnet writes, owner signing or approval retirement.
- Status observation never executes work and carries no signed transaction bytes.
- Memoize successful finalized payloads only, within one operation; no whole-proof or mutable-state caching.
- Preserve exact-original recovery, fresh session/source signing guards and global entitlement keys.
- Keep unknown fees and payment outcomes unknown. Preserve UI framing and 44px touch targets.

## Review Focus

- Signed phases outlasting HTTP wait must resume their own job with no duplicate execution.
- Missing, evicted, completed, cross-wallet and revoked-session lookups must fail safely.
- Transaction payload mutation, concurrent consumers, SDK legacy/v0 messages and fetch-option differences must remain isolated.
- A wallet switch during callbacks, polls or signing must still stop stale operations.
- A late authorization change must archive any complete signed wire before transport is blocked.

### Task 1: Exact job polling and progress interface

Own `server/v3-claim-jobs.mjs`, `server/v3-wallet-claim-jobs.mjs`, a focused X job-route helper, batch entry wiring in `server/routes/v3-x-claims.mjs`, `src/features/shared/wallet-claim.js`, `src/features/rewards/claim-x-reward.js` and focused tests.

**Interfaces:** client `onProgress({stage,phase?,mint?,wallet?})`; stages `preparing`, `awaiting-wallet`, `wallet-signed`, `verifying`. It is a local callback, not serialized. `claimXRewardsBatch` forwards it as request option `onClaimProgress`; the wrapper consumes it. The status route is `POST /api/tokens/:mint/v3-x-claim-batch/status`, using `expectedReceivingWallet` and the exact request's optional `walletApprovalId`, never signed bytes.

- [x] Add failing real client/job integration covering signed 202 followed by stale-base poll; assert one signed relay and one work execution, then final correct response.
- [x] Add negative status-only cases: absent/expired job, wrong wallet/X/mint/approval, signed-body misuse, cancellation and session changes. No status lookup may invoke `start` or resume input.
- [x] Implement bounded observation on existing jobs, preserve legacy execute behavior and original-only recovery.
- [x] Emit validated bounded progress events, preserving all callback/session fences. Run related signing, job, group and browser tests.
- [x] Freeze the batch route file and report the helper contract so root can wire the independent payload memo afterward.

### Task 2: Finalized payload memo

Own new `server/x-finalized-transaction-memo.mjs` and focused tests only; root owns route/funding integration.

**Interface:** `createXFinalizedTransactionMemo(connection, {maxEntries=128}={})` returns a connection facade whose only memoized method is `getTransaction`. All other methods are bound to the original connection. Independent consumer snapshots preserve message `.serialize()` and legacy/v0 SDK behavior.

- [x] Add failing tests for duplicate/concurrent finalized reads, successful reuse, null/error/failed receipts, differing fetch options, bounded eviction, connection/request isolation and mutable returned payloads.
- [x] Implement the bounded facade; skip caching unsupported response shapes while preserving the original response/error behavior. Use current primary docs before any new SDK API.
- [x] Run real offline dispatcher prototype with the facade and assert payload counts decrease while status/account/readiness/sign/send counts and final receipt remain unchanged.
- [x] Report exact safety boundaries and integration instructions. Do not edit the route files concurrently with Task 1.

### Task 3: Request scope and phase UI

Root owns `server/x-wallet-claim-source.mjs`, memo connection integration in X/funding routes after Task 1 freezes its route, a pure claim-progress copy helper, `src/app/controllers/reward-identity.js`, relevant progress/browser tests and inventory.

- [x] Add red integration tests proving one memo per execute operation and trusted nested callbacks share it while separate requests do not; preserve late signing guards and receipts.
- [x] Pass a private optional `getConnection` closure through the existing outer-fee reader to internal funding callbacks. Never accept it from HTTP JSON or bypass source/session checks.
- [x] Add red phase-copy/controller tests. Show the known phase in the existing progress dialog and retain generic safe copy for unknown/unsupported data; only validated receipts show paid.
- [x] Verify populated modal states at 320/390/900/1280 without overflow or visual hierarchy changes.

### Task 4: Review, checks and Devnet release

- [x] Add required regression names to `config/security-tests.json`; run focused integration, source budgets and clean build.
- [x] Obtain independent whole-branch review of status authorization, cache freshness/aliasing and signed-original archival.
- [x] Run full required CI, merge under existing authorization and deploy an exact pinned Devnet image. Compare Mainnet and retained infrastructure identities and retained owner approval hashes.
- [x] Run public smoke checks, preserve evidence and record measured RPC reduction without claiming live wallet payout or fixed wall-clock latency.

Completion evidence: [Devnet release report](../../devnet-x-claim-latency-release-2026-12-12.md).
