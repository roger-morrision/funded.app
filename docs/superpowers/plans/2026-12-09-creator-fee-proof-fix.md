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
3. [x] Review the whole change, run isolated release checks, commit and deploy the exact source. Run real QA single and combined claims through desktop/mobile review, independently verify finalized recipient/vault deltas and same-signature replays, then record evidence.

## Execution ledger

Ruling: Continue inline without an intermediate approval pause. The user explicitly requested repair after the failed live test; the existing deployment authorization covers this creator-claim correction.

Ruling: Preserve concurrent shared-checkout edits. Validate their relevant backend fixes in this isolated checkout based on the currently deployed revision `479d3d82ec2ac5a11a1aed3a0c3bbedf056409ef`.

Live follow-up: Release `78334093` reached wallet approval and durable payout journaling. Its first QA packet expired without an on-chain receipt; recovery's six-second proof scope repeatedly stayed pending. A read-only check measured 5,139ms for the required transaction/status/expiry/receipt checks. Increase the default recovery proof budget to 30 seconds inside the unchanged 120-second overall deadline. The seven-second receipt regression failed at the old default and passed at the new one; independent review found no signing or duplicate-payment changes.

Live follow-up on `17c69dd6`: an unsigned attempt timed out without approval. Its retry reached the actual mobile review and one QA signature, but repeated cold history on the signed request expired that approval before journaling. Both historical signatures were independently absent from chain with expired blockhashes and the wallet balance unchanged. Adopt the concurrent resumable preparation release `ca37b353`, preserving its other fixes. Independent review reproduced two boundary defects in that retained flow: an unchanged expired original was returned pending after definite absence, and recursive combined recovery reset its actor deadline. Add failing real HTTP/fake-clock regressions; freshly recover unchanged originals, continue only after definite absence, reject changed original/source records, and pin combined work to the original actor deadline. Signed resume now performs current readiness and original-payment checks without another cold history pass.

Live follow-up on `f9e64e73`: all services became healthy, and single preparation completed after about 102 seconds without another cold scan on resume. Mobile approval then reached the original 120-second overall deadline during fresh readiness checks, before any new journal or send. Set the single claim's overall actor deadline to 240 seconds, matching combined claims and the client's two 120-second verification phases. Preserve the 85-second cold proof, 30-second recovery, 8-second signing/submission limits and earlier wallet-session expiry. The new fake-clock regression fails at 120 seconds and passes at 240 seconds with one send and unchanged cold-read count.

Live financial acceptance on `2d1a0c9e`: the single 59,259-lamport claim and combined 164,514-lamport claim both finalized. Independent RPC verified both exact vault debits, wallet credits, fees and signatures; net wallet credit 203,773 lamports. The harness incorrectly attempted batch recovery after an already-finalized 200 response and received the correct 409 empty-claim response. Before member replay, add a red/green regression for a discovered receipt metadata loss: single-member recovery dropped the validated batch identity from its saved row. Preserve that identity and reject a batch changed during proof before checking each live member twice without any new approvals or payouts.

Completed: release `9cf25ea5e8c26cfd9c51930caab37ac9567892e0` is live, all monitored Devnet services are healthy, and all seven Mainnet containers are unchanged. All 2,610 committed blobs and eight live runtime files match the release. 927 root tests and 880 security tests passed without skips or failures. The two actual payout receipts were independently verified; on the final build, all five collections returned their original finalized signatures in two replay rounds, the combined endpoint correctly rejected an empty claim, the UI showed finalized claims, and wallet balance stayed 564,769,415 lamports. The QA token has zero remaining creator fees. Evidence: `docs/evidence/creator-fee-claim-fixed-e2e-2026-12-09.json`. Dedicated QA signer used; no physical Phantom device was exercised.
