# Contract audit remediation

Goal: verify F-01 through F-11 against the current checkout and fix demonstrated defects with executable regression tests.

Scope: preserve pre-existing server/reward edits and the external audit artifacts. No deployment, public-network transactions, secrets, or changes to protocol economics.

- [x] Verify every finding and document evidence and qualifications in `audit/VERIFICATION.md`.
- [x] Reproduce F-01/F-02 in Mainnet LiteSVM tests, then require creator consent for immutable automation setup and uncapped operations approvals/payments. Preserve capped protected-SOL automation and Devnet compatibility.
- [x] Reproduce F-03 for SOL and tokens. Permit the current router authority to reserve surplus in canonical historical vaults while retaining original vault seeds, liabilities, pause, review delay, and reserve limits. Avoid adding fund-transfer/migration instructions.
- [x] Reproduce F-09 and require canonical reward ATAs when funding holder/community rewards; retain ordinary wallet token-account support.
- [x] Reproduce and repair F-08 unused-snapshot correction with upgrade-owner-only revocation; preserve opened drops and existing remainder ownership.
- [x] Run focused regressions against the old bytecode (expected failures), rebuild, and rerun. Run the Mainnet suite and relevant Devnet/default compatibility checks.
- [x] Obtain independent read-only review; record unresolved policy/trust decisions (F-04/F-05/F-07/F-08/F-10) and historical-community limitation. CCE unavailable; no index/savings result claimed.
