# Phantom Claim Compute Budget Plan

**Goal:** Accept the evidenced bounded Phantom network-fee prefix without changing the approved payout or weakening signer, fee, expiry, entitlement or replay protections.

The real 6e761138 owner response at 07:49:26 UTC contained two ComputeBudget instructions before the expected router instruction. The payer and blockhash were unchanged. The returned body was rejected before relay completion; read-only inventory at 07:51:30 UTC had zero TEST1 payout rows.

## Design

- Reuse the existing resolved-message inspector for instruction bytes, static account ordering, signer/writable privileges, lookup identity and blockhash. Keep its launch semantics unchanged; expose a claim-specific inspection that also audits total existing compute budgets rather than trusting an exact-message fast path.
- Permit only the existing bounded leading SetComputeUnitLimit/SetComputeUnitPrice forms: no accounts, duplicates, unsupported operations or business changes. Retain 1,400,000 CU and 5,000,000 priority-lamport ceilings.
- Verify the wallet signature over the actual accepted message. Require the authority slot to remain unsigned in the wallet response. Preserve that message and wallet signature through authority cosigning and durable original-wire persistence.
- The backend independently applies the same policy. Before signing a new priority approval, quote its actual compiled message and check wallet balance, rent floor and applicable ATA rent. Invalid/unavailable fee evidence fails closed. Preserve original expiry/session/source/CAS/recovery behavior.
- Never load the owner's key, submit a synthetic payout or replace an uncertain original. Existing unrelated shared-checkout changes remain separate in this managed worktree.

## Tasks

- [x] RED/GREEN claim-message policy tests, including exact original budgets, leading prefix, duplicates, malformed operations, caps/rounding and changed payout data.
- [x] RED/GREEN mobile crypto, real relay and browser/provider handoff; preserve signed bytes and improve claim-specific error reporting.
- [x] RED/GREEN backend canonical validator, actual-fee/rent checks and five submit callers; no authority signing or journal write on fee failure. Review correction derives legacy165 / extension-free Token-2022 ImmutableOwner170 ATA rent and rejects unsupported mint extensions on the new priority path.
- [x] Independent implementation review, root/security/build/source checks with pinned dependencies, and integrate explicitly required security cases.
- [x] Deploy the reviewed exact source without changing Mainnet; verify live controls and prepare the owner to create a fresh QR when ready.
- [ ] Owner approval and independent original finalized payout/fee/vault/receipt/replay verification. Do not mark this accepted from fixture signing alone.

## Verification before integration

- Root independently reran the five changed policy/mobile/backend suites: 57/57 pass. Backend author's broader claim/recovery group: 99/99 pass. Independent mobile/shared/launch review: 87/87 pass; final ATA re-review: 37/37 pass, original rent finding resolved, no remaining findings.
- Syntax (1,726 files), build, source size and CSS budgets pass. Initial full root run exposed undeclared esbuild imports in two pre-existing browser files; the clean pinned installation correctly failed those imports rather than borrowing the shared checkout's packages. Integrate the independently reviewed ec76db5c dependency/status release, already live on Devnet, then run the complete exact-source checks again.
- ec76db5c was observed as the live baseline at `/opt/funded-vip-devnet/ec76db5c-remaining-release/compose.json`; preserve its gateway and price-signer dependency-overlay images when activating the new app/workers. All seven Mainnet containers remained unchanged at this read-only check.

## Deployed exact-source result

- Release `1a585203a4ad6438493ead1129b14db0b7e96f76`: 1,010 root tests; 964 security tests / all 920 required; 180 integration passes / all 176 required with one nonrequired platform skip. Syntax 1,727; source 2,022; build and CSS budgets pass; runtime audit has zero advisories.
- Exact 2,630 source blobs checked before image construction. Mainnet seven containers unchanged; patched gateway and price signer preserved. All monitored services healthy with zero restarts.
- Public audit verified all 40/40 recorded collections at 2026-12-09T08:19:32.890Z. Live read-only two-signer fee quote returned 10,200 lamports for a 200-lamport priority prefix.
- Reloaded owner Rewards: TEST1 0.002448848 SOL unclaimed; claim and claim-all enabled. Expired QR cleared; owner must create a fresh QR when ready. Actual owner approval/finalized payout remains pending.
- Evidence: `docs/evidence/phantom-claim-compute-2026-12-09.json`.
