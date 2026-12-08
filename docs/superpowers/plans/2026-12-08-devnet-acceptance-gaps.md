# Devnet acceptance gaps

**Goal:** Close the independently actionable gaps from the December 7 flow audit, fixing reproduced defects and preserving honest evidence for owner-only steps.

**Approach:** Extend the existing Node acceptance tools and finalized-receipt auditors. Keep the current financial rules, program identity and production schedules. Work on `codex/devnet-acceptance-gaps`; leave Mainnet untouched.

## Execution

- [x] Audit the newly completed UTC daily bonus and current holder/protocol/buyback receipts against finalized Devnet transactions.
- [ ] Add meaningful acceptance coverage where the public observers currently cannot prove a full lifecycle; distinguish fresh execution, historical proof and guards in results.
- [ ] Exercise duplicate, timeout and process-crash recovery with a bounded disposable Devnet transaction and retained same-signature journal; do not inject faults into shared production workers.
- [ ] Prepare authenticated X/admin journey checks without bypassing owner authentication or sending email before an explicit owner request.
- [ ] Run current desktop/mobile browser coverage and required source/integration checks; investigate reproducible failures before modifying application behavior.
- [ ] Review the changes, record reproducible evidence, and list only genuinely unresolved owner interactions or environmental blockers.

## Evidence rules

Observed API `paid` flags do not replace independent recipient-credit proofs. A successful isolated transfer does not certify every production-worker crash boundary. Authentication guards do not prove a fresh authenticated owner journey. Tests and historical records are never relabelled as newly executed end-to-end flows.

## Ledger

- Initial investigation: clean checkout at `c12ace2f`; CCE and review-graph tools unavailable. Existing receipt verifiers already cover historical holder, bonus, operations, community, buyback and X receipts. The automated flow registry deliberately marks observers partial. Daily bonus API reports December 7 sources paid, requiring a new independent audit.
- Branch creation required sandbox approval for Git metadata and succeeded. Existing dependencies are installed; no dependency changes planned.
- Current receipt audit: 13 holder schedules and all 45 payments for December 7 verified. Additional financial audit verified 109 records, with zero unverified or pending. Full reports retained under `docs/evidence/`.
- Reproduced replacement-signature risk in harness funding/refund retries. Regression tests failed, then passed after removing signer retries, marking uncertain submissions non-retryable, reconciling the original signature, and rejecting unsafe integer balances.
- Isolated live crash probe passed with one 0.001 SOL transfer from a throwaway payer. Its process was killed before confirmation; read-only recovery verified exact message and balances twice, without signing or submitting again. QA creator funding was identity-pinned and unused funds refunded. The public RPC faucet was closed; no faucet-funded probe transaction was created.
- Independent review found a Windows case-alias overwrite risk. Added failing case/hardlink regressions; fixed realpath/inode identity checks; all 13 focused recovery tests passed. Re-review found no remaining concrete findings.
- Current desktop/mobile smoke run: 76 passed, six prerequisite skips, zero failures. Corrected the automatic-wallet test's capability precondition. Production integration: 180 passed, one platform skip, all 176 required cases passed. Sandbox loopback denial was reproduced directly; unrestricted rerun passed.
- Existing CSS budget fails at 139/138 files and 2686/2683 hex colors (537/538 important declarations). This task changes no stylesheets; no budget was raised or check weakened.
- Owner agreed to perform fresh authentication. Existing Edge Rewards tab is present, but browser control times out while selecting it. Asked owner to sign in with X and bind receiving wallet directly; admin step follows. Do not infer authenticated success from receipt audits.
- Remaining scoped gaps are listed in `docs/evidence/devnet-acceptance-2026-12-08.json`; no global all-flows-passed claim is made.
