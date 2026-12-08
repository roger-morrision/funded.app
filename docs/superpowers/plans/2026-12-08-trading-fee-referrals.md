# Trading-fee referral implementation plan

**Goal:** Pay and display three-level app trading-fee commissions using the active creator-fee rates, and include full three-level fees in Daily referrer bonus rankings.

**Spec:** `docs/superpowers/specs/2026-12-08-trading-fee-referrals-design.md`

**Architecture:** Shared exact policy/allocation helper; immutable fee quotes and finalized receipt ledger; recipient-authenticated durable claim service; browser fee routing and referral display; versioned bonus scoring. Existing receipt and signer boundaries remain authoritative.

- [x] Add shared policy/allocation math and targeted failing/passing tests.
- [x] Implement independently testable quote, receipt and claim services with SOL/token proofs and persistence.
- [x] Wire browser trade construction, fee review and referral claims using the agreed quote interface.
- [x] Version three-level bonus evidence and preserve historical snapshots/reconciliation.
- [x] Integrate routes, persistence, policy exposure and payout-reserve protection.
- [x] Run focused regressions, source/build checks and affected browser states; independently review financial changes.
- [x] Record actual verification and any activation/manual acceptance work still required.

Parallel work has separate file ownership and fixed interfaces. Root owns shared allocation module, integration, final tests and review. No agent may deploy, sign a live transaction or modify the earlier acceptance files.

Root executed isolated Devnet financial acceptance with disposable referral wallets and independently rechecked finalized messages and balances. Evidence and rollout limitations are recorded in `docs/evidence/app-trading-fee-referrals-2026-12-08.json` and its linked live manifest. Deployment and activation remain pending. Earlier owner-authentication and production-worker acceptance gaps remain open in `docs/evidence/devnet-acceptance-2026-12-08.json`.
