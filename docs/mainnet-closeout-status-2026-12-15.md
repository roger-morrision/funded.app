# Mainnet closeout — 15 December 2026

**Mainnet remains no-go.** The original contract CI run for `fe9df802` failed because its unreviewed candidate pins described older bytes. Clean frozen-source builds now reproduce all four new variants, and the unadmitted proposal metadata has been refreshed without changing any financial approval. This work does not complete missing product integration or live financial acceptance.

## Repairs

- Devnet mint-intent signing retains the exact generation, kind, and metadata identity through the asynchronous local signing callback.
- Mainnet preparation, persistence, archive, and registration retain complete process ownership through awaited RPC/database work. Closed process admission refuses before caller inputs; unadmitted financial work refuses before request/dependency getters.
- Saved preparation values remain bound to the actual process-owned descriptor seal. Post-COMMIT acknowledgements and signed-wire acknowledgements identify the retained original despite caller mutation.
- Read-only candidate observations retain selected ELF bytes, public identity, and two independently selected readers. Funding observations retain the validated payer, allocation, bank, and balance. Quotes retain selected budgets and refuse a protected reserve below 3 SOL before RPC reads. The separate 15 SOL funding ceiling remains enforced.
- The compiler identity self-check cleans up the MSVC PDB sidecar, preventing a successful Windows self-check from failing during temporary-file cleanup.
- Contract CI replaces removed Rust filters that silently ran zero tests with maintained compiled-VM cases on both profiles. The runner rejects zero, ignored, failed, or incorrectly named cases. Every configurable Devnet execution explicitly carries the fresh unreviewed source/bytecode manifest.

The frozen source passed **2,396/2,396 tests**, including all **2,313 required cases across 372 files**; the unit portion is **395 cases**. Mainnet library checks passed **42 portable and 42 actual isolated PostgreSQL cases**. Offline production integration passed all **177 required cases** (181 passes and one existing nonrequired Windows skip). The new exact ELF passed **68 offline VM cases**, including 17 financial replays of retained public captures. Both post-refresh read-only browser builds passed. These overlapping engineering counts must not be added or treated as live acceptance. [Verification evidence](evidence/mainnet-closeout-verification-2026-12-15.json).

## Contract review boundary

The new proposal selects clean source `6366423a`, contract tree `ea60b22409622da8d1eca5bfb7a2594890960ed1`, and a 1,146,720-byte ELF with SHA-256 `148a139948174fc05f9278d6432308502448423073f2859e8ddb4c12dccbde78`. All four clean builds are byte-identical to the earlier `fe9df802` CI artifacts; the contract tree differs because the maintained paired-rounding test was enabled for configured Devnet. The older candidate had tree `9ab900862d62fd7cbb35fac0e577307ec5d306dc` and different bytes. Its prior exact-byte review does not cover the new artifact.

The [original CI diagnosis](evidence/mainnet-contract-ci-review-packet-2026-12-15.json) remains historical evidence. The [clean-build proposal evidence](evidence/mainnet-candidate-refresh-2026-12-15.json) records actual new provenance and VM scopes. All four prior metadata documents and conditional reviews are retained in the [full historical archive](evidence/mainnet-unadmitted-proposal-history-2026-12-15.json). Current independent review, conditional review, and full ProgramData admission remain null; activation remains false and the deployed Devnet runtime commitment is unchanged. Strict bytecode/provenance checks remain enabled. Final committed-source reproduction and hosted CI status are separate checks.

## Remaining work

| Gate | Required completion |
|---|---|
| Devnet Standard/private producers | Release-bound independently reviewed runtime economics and supported agency-bearing Standard transaction shape (the product fee policy and required Standard agents are already defined); complete private router initialization, setup, wallet capture, registration, and source publication. Additional trade/referral/X/paired financial families and genuine agency provider delivery/billing remain incomplete. |
| Mainnet application integration | Startup-owned isolated durable store, authenticated browser/HTTP wallet handoff, actual Mainnet custody signing issuance, server-owned per-original transport approval, finalized registration and recovery. Existing preparation/handoff/transport libraries alone do not provide these capabilities. See the [exact module and input matrix](mainnet-browser-integration-gaps-2026-12-15.md). |
| Exact release and operations | Independent review and exact-byte financial replay of the new artifact, full deployed ProgramData commitment, admitted release/launch/custody policies, guardian/cold-owner approval, backup/restore/rotation/host recovery and endurance evidence. |
| Funding and costs | At **11:16:47 Bangkok time**, the selected payer balance was **0 SOL**. Rent plus the protected reserve for this exact unreviewed artifact was **5.953671775 SOL**, before six unknown fee/retry/setup/LUT/liquidity/canary budgets. This is an incomplete read-only quote, not a funding recommendation or deployment authorization. [Current artifact quote](evidence/mainnet-current-ci-budget-2026-12-15.json). |
| Genuine acceptance | Actual Devnet owner/wallet/X/admin journeys, current-policy rewards, genuine community/cohort/history and original-preserving recovery. After Devnet closeout and release admission, complete all 14 selected-program Mainnet live cases; synthetic fixtures and old consumed cases cannot replace them. |

Public Mainnet checks at **11:17:00 Bangkok time** returned HTTP 200 but explicitly reported `ready:false` and `mainnetActivationAuthorized:false`; the app still identified `f1dc7a2a`. [Public evidence](evidence/mainnet-public-closeout-status-2026-12-15.json). The Devnet read-only preview deployment remains separately recorded at `e30643dd`. No deployment, funding, signer invocation, on-chain transaction, or Mainnet activation was performed in this closeout.
