# Coverage

Method: static source reading at HEAD `c4524d30...2e37a`. Nothing was compiled or run.
"Reviewed" means read and reasoned about, not tested. Coverage levels:

- **Full**: read in full.
- **Partial**: some of the file was not read.
- **Skim**: grepped or glanced at.

## 1. Instructions

### developer-token-lock (`lib.rs`)

| Instruction | Level | Checks relied on | Result |
|---|---|---|---|
| `initialize_and_lock` | Full | creator signer; source owned by creator; lock PDA `[seed, mint, creator]`; vault = canonical ATA of the lock; mint has no authorities and only metadata extensions; Token-2022 only; no delegate or close authority; amount <= supply/5; received amount checked | No finding |
| `release` | Full | PDA seeds and `has_one`; time and once-only; balance delta on vault and destination; destination is the creator's ATA | No finding |

### funded-fee-router (all builds)

| Instruction | Level | Key invariant | Result |
|---|---|---|---|
| `initialize` | Full | upgrade owner signs; header written once (`create_router_account` requires an empty system-owned account) | OK |
| `initialize_mint_automation_v3` | Full | authority-only, creator not required | F-02 |
| `initialize_protected_mint_v3` | Full | authority only by address (fixed: signer plus server co-sign; agency paths not exposed, see REPORT) | F-06 |
| `settle_mint_v3`, `settle_mint_v3_auto` | Full (via `settle_collection`) | amount <= fresh router balance; dust carry exact | OK |
| `approve_protected_withdrawal_v3`, `disburse_protected_mint_v3` | Full | single-use approval, budget caps, directed ceilings, recipient exclusions | F-01 (delay and cap) |
| `rotate_authority` | Full | 3 signers; header and mint routers updated | F-03, F-05 |
| `initialize_reward_vault`, `initialize_reward_reserve` | Full | current authority | F-03 |
| `create_reward_cycle`, `create_reward_cycle_token` | Full | reserve <= balance; Mainnet delay | F-04 |
| `expire_reward_cycle` | Full | grace period, only unpaid released | OK (hot key can expire after 30d) |
| `payout_reward_sol`, `payout_reward_token` | Full | Merkle leaf, per-recipient PDA, totals, exact token delivery | OK |
| `initialize_community_drop`, `..._from_reward_vault`, `approve_community_snapshot` | Full | two-key approval, exact moved amount | F-03, F-08 |
| `claim_community_drop`, `close_community_drop` | Full | Merkle, window, exact delta | F-08 |
| `initialize_and_lock`, `initialize_and_lock_for`, `release` (router copy) | Full | same as standalone | No finding |
| `initialize_token_ledger_v3`, `settle_mint_token_v3` | Partial | custody accounting, per-vault owner check | OK |
| `approve_protected_token_withdrawal_v3`, `disburse_protected_mint_token_v3` | Full | as SOL path | F-01, F-09 |
| `approve_agency_withdrawal_v3`, `disburse_agency_mint_v3`, `bill_agency_promotion_v3` | Full | as SOL path | F-01 |
| `buyback_configured_mint_v3` / `buyback_mint_v3` | Partial (lines 1-359 of handler, unit tests skimmed) | price signer != authority; pool schema; burn exactness; spent measured by lamport delta | OK; price quality is off-chain |
| `convert_token_budget_v3` | Partial (lines 150-346) | Mainnet price signer; pinned pools; budget; delta checks | OK; not fully read |
| `configure_buyback_price_signer` | Full | upgrade owner; signer != owner | OK |
| `configure_rich_assets`, `propose_rich_authority`, `accept_rich_authority` | Full | revision monotonic; market validation | OK; trust assumption |
| `configure_protocol_guard`, `set_protocol_pause`, `cancel_reward_cycle` | Full | guardian != hot key; guardian can only pause | OK; F-04, F-05 |
| `configure_operations_automation_cap` | Full | authority and creator both sign | OK; see F-01 |
| `launch_atomic_v1` (Devnet only) | Full | allow-list decoder, no extra signers | OK; not in Mainnet build |

### Not reviewed or Devnet-only

| Item | Level |
|---|---|
| `agency_policy_v3`, `agency_rules_v3` (config, init, settle) | Not read |
| `agency_buyback_v3`, `buyback_curve_v3` | Skim (grep only) |
| `reward_bitmap`, `reward_cleanup` (Devnet only, `lib.rs:330-353`) | Not read |
| `recover_qa_v3` (feature `historical-qa-recovery`, rejected for Mainnet in `build.rs`) | Not read |
| Legacy non-V3 instructions (`settle`, `settle_mint`, `migrate_*`, `repair_header`, `recover_wrapped_sol`; excluded from V3 builds) | Not read |
| `buyback_v3.rs` tests, `token_convert_v3.rs` first 150 lines and tests | Skim |

## 2. Account constraints and financial invariants checked

- PDA and bump binding for every vault, policy, ledger, approval and cycle seen: seeds use the program ID; bump comes from stored
  state; no non-canonical bump used.
- Router header validation (`assert_current_router_authority`): owner, length, magic, version, policy hash, authority, bump,
  not paused.
- Custody: category vault PDAs are system-owned; no instruction lets one vault pay another or the router (explicit checks in
  every disburse).
- Budget: `withdrawn <= paid` per category on every path; `paid` only grows through settle.
- Reward: `distributed <= total`; `outstanding` rises by `create` and falls by payout, expire and cancel; per-recipient PDA
  blocks double payment; proof length <= 32; leaf binds cycle, recipient, asset, amount, index.
- Rounding: `allocate_increment` / `advance_ceiling` carry the remainder; reasoned that totals are conserved.
- Token programs: classic vs Token-2022 differentiated; transfer-fee mints make exact-delta checks fail (denial only).
- `init_if_needed`: used in `configure_buyback_price_signer` (upgrade-owner gated) and `configure_rich_assets` (authority
  gated); no reinitialisation path found.
- Arbitrary CPI: swap programs pinned to Pump and PumpSwap IDs; account lists schema-checked; authorised vault signs only
  for the pinned CPI.

## 3. Explicitly unreviewed

- Everything in the "Not reviewed" table above.
- Dynamic behaviour: no test execution, no fuzzing, no property tests, no local-validator exploit reproduction.
- Account-size and rent behaviour of the extension trailer on `MintFeePolicyV3` (`protected_v3.rs:10-12`) under a real runtime.
- Off-chain: `server/fee-router-service.mjs`, transaction builders, keepers, `reward-merkle.js`, the Merkle generator for
  rewards, the price-signer market module, deployment scripts, and the environment defaults for signer keys.
- Live chain state (program IDs, upgrade authority, deployed ELF hash) and any IDL (none is checked in).
