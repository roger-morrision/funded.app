# Draft fixes for F-01, F-02, F-03

Nothing here is applied to the crate, compiled or tested (no Rust toolchain on this machine).
Nothing under `contracts/` was changed.

| Finding | Draft | Behaviour change |
|---|---|---|
| F-01 | `0001-automation-limits.patch` | Mainnet only. Category-1 payouts on the token and agency paths need the creator's live signature. The protected-SOL path keeps its per-mint cap and daily cap. |
| F-02 | same patch | Mainnet only. `initialize_mint_automation_v3` needs the creator's signature. |
| F-03 | `reward_migrate.rs` plus wiring in the patch | New upgrade-owner-gated instructions `migrate_reward_vault_sol` and `migrate_reward_vault_token`. They move only the surplus above the old reserve's `outstanding`, so committed cycles stay backed. |

## Trade-offs to decide

- **F-01 option A (drafted)**: creators must sign each ops withdrawal on token and agency mints, so ops payouts on those
  mints stop being fully automatic. Option B keeps automation: add `operations_automation_cap` and
  `operations_automation_withdrawn` to `MintAgencyPolicyV3` and a token-denominated cap on `MintTokenLedgerV3`, then enforce
  as `protected_v3.rs:307-323` does. That changes account layouts, which is cheap only while nothing is deployed on Mainnet.
  Choose before Mainnet.
- **F-03**: the migration is a one-off recovery after each rotation. A structural alternative is deriving vault PDAs from a
  fixed genesis authority. That breaks existing vault addresses and clients, so it was not drafted.
- The migration needs the new authority's vault and ATAs to exist first (`initialize_reward_vault`,
  `initialize_reward_reserve`, ATA creation). Add those steps to the rotation runbook.
- The new instructions change the program's instruction set and IDL; update clients and `signer-policy.mjs`. They need the
  upgrade owner, so they belong on the denied-for-hot-keys list in `DENIED_ROUTER_INSTRUCTIONS`.

## Regression tests to add (LiteSVM, Mainnet feature)

1. F-01: for token and agency policies with an automation record and an approval older than 1h, a category-1 disburse without
   the creator signature fails with `OperationsAutomationCapExceeded`; with the signature it succeeds. The protected-SOL path with
   cap 0 still fails, and with a sufficient cap still succeeds.
2. F-02: `initialize_mint_automation_v3` without the creator signature fails.
3. F-03: after a rotation, `migrate_reward_vault_sol` / `_token` signed by the upgrade owner moves exactly
   `balance - outstanding`; the old cycle still pays out in full; a non-owner signer, a paused router, mismatched mints, or
   old == current authority all fail; the successor can then create a cycle over the moved surplus. Extend
   `audit/poc/rotation_strands_reward_vault.rs` for this.

## Before merging

Run `npm run check` (500 lines / 40 KB per file; `reward_migrate.rs` is about 130 lines), then `cargo build-sbf` for the
default, devnet and mainnet feature sets, then the LiteSVM tests above. Other sessions share this checkout, so apply the patch
on its own branch.
