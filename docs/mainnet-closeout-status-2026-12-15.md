# Mainnet closeout — 15 December 2026

**Mainnet remains no-go.** The contract CI run for `fe9df802` completed with a failure at frozen-candidate identity gates. This work repairs demonstrated software defects and prepares the changed contract bytes for review. It does not complete the missing product integration or live financial acceptance.

## Repairs

- Devnet mint-intent signing retains the exact generation, kind, and metadata identity through the asynchronous local signing callback.
- Mainnet preparation, persistence, archive, and registration retain complete process ownership through awaited RPC/database work. Closed process admission refuses before caller inputs; unadmitted financial work refuses before request/dependency getters.
- Saved preparation values remain bound to the actual process-owned descriptor seal. Post-COMMIT acknowledgements and signed-wire acknowledgements identify the retained original despite caller mutation.
- Read-only candidate observations retain selected ELF bytes, public identity, and two independently selected readers. Funding observations retain the validated payer, allocation, bank, and balance. Quotes retain selected budgets and refuse a protected reserve below 3 SOL before RPC reads. The separate 15 SOL funding ceiling remains enforced.
- The compiler identity self-check cleans up the MSVC PDB sidecar, preventing a successful Windows self-check from failing during temporary-file cleanup.

Integrated verification and the contract workflow's obsolete zero-test filters are being finalized; final results belong in the accompanying evidence packet.

## Contract review boundary

The current CI artifact has contract tree `c692af97fcac25d535deca96cbb86c56e1fc5ee9`, is 1,146,720 bytes, and has ELF SHA-256 `148a139948174fc05f9278d6432308502448423073f2859e8ddb4c12dccbde78`. The frozen candidate has tree `9ab900862d62fd7cbb35fac0e577307ec5d306dc` and different bytes. Compiler, lockfile, build settings, program identity, and conversion-pool selections match; the prior exact-byte review does not cover this changed artifact.

The [contract review packet](evidence/mainnet-contract-ci-review-packet-2026-12-15.json) retains the artifact URL, hashes, comparison, CI outcomes, and bounded source observations. No reviewed manifest, candidate pin, release approval, or deployment authority was replaced to make the workflow green.

## Remaining work

| Gate | Required completion |
|---|---|
| Devnet Standard/private producers | Independently approved platform economics and supported agency-bearing Standard transaction shape; complete private router initialization, setup, wallet capture, registration, and source publication. Additional trade/referral/X/paired financial families and genuine agency provider delivery/billing remain incomplete. |
| Mainnet application integration | Startup-owned isolated durable store, authenticated browser/HTTP wallet handoff, actual Mainnet custody signing issuance, server-owned per-original transport approval, finalized registration and recovery. Existing preparation/handoff/transport libraries alone do not provide these capabilities. See the [exact module and input matrix](mainnet-browser-integration-gaps-2026-12-15.md). |
| Exact release and operations | Independent review and exact-byte financial replay of the new artifact, full deployed ProgramData commitment, admitted release/launch/custody policies, guardian/cold-owner approval, backup/restore/rotation/host recovery and endurance evidence. |
| Funding and costs | At **11:16:47 Bangkok time**, the selected payer balance was **0 SOL**. Rent plus the protected reserve for this exact unreviewed artifact was **5.953671775 SOL**, before six unknown fee/retry/setup/LUT/liquidity/canary budgets. This is an incomplete read-only quote, not a funding recommendation or deployment authorization. [Current artifact quote](evidence/mainnet-current-ci-budget-2026-12-15.json). |
| Genuine acceptance | Actual Devnet owner/wallet/X/admin journeys, current-policy rewards, genuine community/cohort/history and original-preserving recovery. After Devnet closeout and release admission, complete all 14 selected-program Mainnet live cases; synthetic fixtures and old consumed cases cannot replace them. |

Public Mainnet checks at **11:17:00 Bangkok time** returned HTTP 200 but explicitly reported `ready:false` and `mainnetActivationAuthorized:false`; the app still identified `f1dc7a2a`. [Public evidence](evidence/mainnet-public-closeout-status-2026-12-15.json). The Devnet read-only preview deployment remains separately recorded at `e30643dd`. No deployment, funding, signer invocation, on-chain transaction, or Mainnet activation was performed in this closeout.
