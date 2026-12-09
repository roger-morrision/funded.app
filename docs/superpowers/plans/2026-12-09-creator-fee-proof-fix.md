# Creator-fee verification and signature retention

> **For agentic workers:** Execute inline using superpowers:executing-plans. Use one final independent code review.

**Goal:** Complete creator-fee claims on funded.vip despite proof work lasting beyond one HTTP request, while preserving the original wallet signature and duplicate-payment guards.

**Architecture:** Buffer signed bodies before detaching claim work. Run slow recipient proofs as bounded jobs with fresh authorization checks on each HTTP call. Poll `verifying` responses in the shared wallet-paying client, sending each signed approval once and checking its existing job with unsigned polls.

**Tech stack:** Node HTTP, Solana transactions, browser JavaScript, Playwright, existing Docker Devnet release process.

**Spec:** `docs/evidence/creator-fee-claim-e2e-2026-12-09.json` and the user's instruction to fix the live failures.

## Constraints and review focus

- Preserve exact instructions, wallet fee payer, policy proofs, durable signature journals and replay protection.
- Preserve malformed-body rejection and session/origin/ownership checks before protected work.
- Proofs still have an absolute deadline; late work must not write, sign or send.
- `verifying` before and after approval must not cause an extra wallet signature or signed-body resubmission.
- A permanently pending job must return a bounded, useful retry result.
- Build from the deployed source baseline, excluding concurrent unrelated changes. Deploy only funded.vip Devnet.

## Tasks

1. [x] Reproduce detached request-body loss and the valid 25.7-second proof failure against the deployed baseline with real HTTP regressions; validate the existing in-progress backend fixes.
2. [x] Add and run failing client regressions for asynchronous preparation/submission and bounded polling; implement minimal polling. Check focused claim, authorization, recovery and replay coverage plus source budgets.
3. [ ] Review the whole change, run isolated release checks, commit and deploy the exact source. Run real QA single and combined claims through desktop/mobile review, independently verify finalized recipient/vault deltas and same-signature replays, then record evidence.

## Execution ledger

Ruling: Continue inline without an intermediate approval pause. The user explicitly requested repair after the failed live test; the existing deployment authorization covers this creator-claim correction.

Ruling: Preserve concurrent shared-checkout edits. Validate their relevant backend fixes in this isolated checkout based on the currently deployed revision `479d3d82ec2ac5a11a1aed3a0c3bbedf056409ef`.

Live follow-up: Release `78334093` reached wallet approval and durable payout journaling. Its first QA packet expired without an on-chain receipt; recovery's six-second proof scope repeatedly stayed pending. A read-only check measured 5,139ms for the required transaction/status/expiry/receipt checks. Increase the default recovery proof budget to 30 seconds inside the unchanged 120-second overall deadline. The seven-second receipt regression failed at the old default and passed at the new one; independent review found no signing or duplicate-payment changes.
