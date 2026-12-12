# Connected-wallet X claims Implementation Plan

> **For agentic workers:** REQUIRED SUB-SKILL: Use superpowers:subagent-driven-development for independent tasks, or superpowers:executing-plans for inline execution.

**Goal:** Let the authenticated X owner receive an unbound X payout in their current verified connected wallet, including after fully finalized funding by another wallet.
**Architecture:** Preserve independent X and wallet authentication, source-global entitlement keys and immutable originals. Add request expectations and prompt fences; distinguish finalized foreign funding history from active foreign attempts.
**Tech Stack:** Existing Node test runner, Solana SDK, durable claim stores and browser fixtures; no dependencies.
**Spec:** ../specs/2026-12-12-x-connected-wallet-claims-design.md

## Global Constraints

- Work only in this isolated worktree; preserve unrelated primary-checkout changes.
- No Mainnet runtime changes, actual owner signing or financial actions.
- Never reset an existing approved/prepared claim or add wallet-specific entitlement IDs.
- Never attribute another wallet's fees to the current recipient.
- Record failing regressions before implementation and run focused tests before required CI.

## Review Focus

Receiver authorization, cross-tab session changes, obsolete wallet prompts, native proof binding, unknown fee coverage, globally consumed sources, concurrency and immutable original recovery.

## Task 1: Finalized foreign funding

Own `server/x-wallet-claim-source.mjs` and focused source-reader tests. First add a failing regression for successful verified finalized funding by wallet A supporting an unbound claim by B. Preserve/add negative tests for every active, wallet-only, signing, failed or inconsistent foreign original. Validate retained proofs against A; only B's fees enter B's summary. Run source-reader and multigroup/prefunding regressions. Report red/green evidence without committing another task's edits.

## Task 2: Captured wallet and prompt fences

Own `src/features/shared/wallet-claim.js`, `src/features/rewards/claim-x-reward.js` and focused client tests. Add failing tests for wallet changes during SDK/blockhash waits, callback and between signatures. Fence before every prompt and after every individual signature. Every X request, poll and signed relay carries `expectedReceivingWallet` from the captured session; confirm existing relay wrappers preserve it. Run existing client claim/signing tests. No arbitrary address UI or primary-wallet binding.

## Task 3: Server expected-wallet contract

Own `server/routes/v3-x-claims.mjs`, route contract tests and shared fixture only if needed. Add red regressions proving mismatched or malformed expectation cannot create a job, funding draft or claim; a matching independently authenticated alternate wallet can proceed; absent expectations retain legacy behavior. Validate batch before job admission, single before store/funding work, and repeat through internal forwards. Return a clear 409 `WALLET_CLAIM_CHANGED` for mismatch. Preserve session rechecks and original-only safeguards.

## Task 4: Integration and release

Root owns security-test inventory, spec/plan and review ledger. Review each task for spec and quality, add required regressions to inventory, run affected journeys and mandatory checks/build. Inspect affected rendered claim states using isolated contexts. Obtain independent whole-branch review, resolve findings, then integrate and deploy only Devnet under existing deployment authorization. Report personal-wallet verification and any immutable old-claim limitation accurately. Do not repeat already completed historical payouts.

## Review fix wave

The independent review found four release blockers within this flow. One fixer owns the complete source/test wave: protect native originals from the legacy background worker (including sibling and commit races), reject ambiguous foreign history without breaking same-wallet legacy recovery, match original/proof phases and native receipt shapes, preserve mixed-case member sets during internal batch recovery, and finish a selected single remaining/pending funding source before combined binding. Root owns additive security inventory and final release checks. Every fix needs a failing regression, focused green run and one independent scoped re-review before deployment. No source-global entitlement or immutable approval retargeting is authorized.
