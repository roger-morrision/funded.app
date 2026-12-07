# Independent AI second review — ExUNA Mainnet program candidate (2026-12-07)

**This is an AI second review (Claude Code, Opus 5.5), not a professional security audit.** It must not be recorded or
presented as an external audit. The reviewer did not write or build the candidate. Read-only: no deployment, signing,
transactions, pushes, or edits to contract source or `config/` were made. No secrets were read.

## 1. Candidate

| Field | Value |
|---|---|
| Program ID | `ExUNAWehW776wp6Aw8noYkuGDMvgdHYKdk7jGm6PXghZ` |
| Source revision | `7a5993042be21325b3b1bf80253b32245cb50fd0` |
| Contract tree (`contracts/funded-fee-router`) | `91947437a909c06994ce4c07ece9c3e2d98374c9` (verified with `git rev-parse`) |
| Expected ELF | 1,149,776 bytes, SHA-256 `f349aca61b089f89be44aa7f832a4b23a00813a3815b3785b4c69b3fd6127e6e` |
| Conversion pools | `EPjFWdd5AufqSSqeM2qN1xzybapC8G4wEGGkZwyTDt1v:Gf7sXMoP8iRw4iiXmJ1nq4vxcRycbGXy5RL8a8LnTd3v` |
| Previously reviewed candidate | `5d80bb596b825877311d2a7679d7abcf002b0e24` (Hermes, 2026-11-26) |

## 2. Independent rebuild

**Hash match: YES.** The ELF is byte-identical to the candidate.

| Property | Expected | Rebuilt here |
|---|---|---|
| Size | 1,149,776 | 1,149,776 |
| SHA-256 | `f349aca6…6127e6e` | `f349aca61b089f89be44aa7f832a4b23a00813a3815b3785b4c69b3fd6127e6e` |
| Contract tree | `91947437…` | `91947437a909c06994ce4c07ece9c3e2d98374c9` |
| Lockfile SHA-256 | `d09534a7…` (evidence) | `d09534a70f3c4f4fa3d70297aa2b8f9b8f3cb38ecc4ee6e62bfd264412f35b33` |
| Compiler (`cargo-build-sbf`) SHA-256 | `e74835c5…` | `e74835c5f7b9147151f8d1970e4433a3e5c6f95fc9b1c1bcaffdb423b54678bd` |
| Toolchain | | `cargo-build-sbf 4.1.0`, `platform-tools v1.54`, `rustc 1.89.0` |

Method, run 2026-12-07 01:46–01:55 UTC:

- Docker image `funded-node24-dev`, after `apt-get install build-essential bzip2 pkg-config`.
- Volume `funded-buyback-review-tools-20261201`:
  - Agave 4.1.2 archive SHA-256 `5991d027a686eb419a709a479178b33eb83501e8a2bfbf599a81a286bfcbf770`, re-hashed before use.
  - Host Rust 1.97.1 and the shared cargo registry cache.
- A **fresh `HOME`**, with platform-tools installed by `cargo-build-sbf --tools-version v1.54 --install-only`. It did not reuse
  the earlier session's platform-tools.
- A clean `git clone --no-local` checked out at `7a5993042b` (0 dirty files).
- My own empty target and output directories (`/t/review-claude-20261207/`), not the existing `exuna-7a59…` ones.
- `FUNDED_MAINNET_PROGRAM_ID=ExUNA…` and `FUNDED_MAINNET_CONVERSION_POOLS` from the candidate record.
- Built with `scripts/build-mainnet-contract.sh`, exit 0.

Record verifier (`scripts/verify-mainnet-review-candidate.mjs`):

- At `7a5993042b` itself, it fails because the records committed at that revision still describe the old candidate
  (tree `3bfddf88`). The records for this candidate were committed later.
- Against the current records on this branch (`config/` last changed in `c058d4d6`), every candidate check passes:
  contract tree, program ID, the deployment plan's selected program ID, conversion pools, ELF size and hash, compiler
  hash and build settings.
- It then stops only at the `HEAD == artifact revision` check. That failure is by design for a build of an older
  revision and is not a mismatch.

## 3. Mainnet VM suites against the exact ELF

Run from the same clean clone:

- `FUNDED_ROUTER_TEST_SO` set to a copy of the rebuilt ELF above.
- ExUNA program ID and the candidate conversion pools.
- `cargo test --locked -p funded-fee-router --features mainnet-v3-program …`.
- `npm ci --ignore-scripts` first, for the `rich_assets` Node fixture.

| Suite | Passed | Failed | Ignored |
|---|---|---|---|
| `app_account_setup` | 4 | 0 | 0 |
| `rich_assets` | 11 | 0 | 0 |
| `protocol_guard` | 25 | 0 | 0 |
| `reward_mainnet_gates` | 1 | 0 | 0 |
| `fresh_loader_deploy` | 1 | 0 | 0 |
| `--lib` | 29 | 0 | 0 |
| **Total** | **71** | **0** | **0** |

This matches the 71/71 in `docs/evidence/mainnet-candidate-rebuild-2026-12-06.json`. The `protocol_guard` run includes
the audit regressions this review relies on:

- `audit_regressions::{token,agency}_operations_{approval,payment}_requires_creator*`
- `immutable_automation_requires_creator_consent`
- `successor_can_reserve_historical_{sol,token}_surplus*`
- `successor_can_initialize_historical_reserves`
- `reward_funding_rejects_noncanonical_token_accounts`
- `operations_review_delay::*` (4)
- `snapshot_revoke::owner_can_correct_snapshot_only_before_drop_exists`
- `referral_consent::operator_chosen_referrals_require_creator_consent_at_approval_and_payment`
- `devnet_and_unprotected_entrypoints_are_absent_from_mainnet_build`
- `native_collection_preserves_carried_dust_without_recollecting_it`

The exact-ELF Mainnet capture replays (`cpi_buyback`, `cpi_conversion`) were **not** run (see section 7).

## 4. Source review

Scope: `git diff 5d80bb596b..7a5993042b -- contracts/funded-fee-router` (33 files, +2,563/−145), with the Mainnet
(`mainnet-v3-program`) build read in full for the changed handlers: `automation_v3`, `protected_v3`,
`agency_disburse_v3`, `token_fees_v3`, `reward`, `community`, `snapshot_revoke`, `guard`, `policy_v3` and
`agency_policy_v3` settlement, `token_convert_v3`, `buyback_v3`/`agency_buyback_v3` pool schema, `state.rs`, `constants.rs`.
Also read `audit/REPORT.md`, `audit/VERIFICATION.md` and the remediation commits `d4593b74`, `c279b20e`, plus the
off-chain callers that the changed layouts touch (`mint-router-v3.js`, `server/community-app-owner.mjs`,
`server/signer-policy.mjs`). Devnet-only code (`atomic_launch_v1`, bitmap, QA recovery) is excluded except to confirm it is
feature-gated out of the Mainnet build.

### 4.1 Authority and signer checks — OK

- Every changed mutating handler still calls `assert_current_router_authority` on a `Signer` (approve/disburse on all
  three policy paths, reward reserve and cycle creation, community open, `configure_operations_automation_cap`).
- `initialize_protected_mint_v3` now takes `authority: Signer` (`protected_v3.rs:81`) and checks it against the router
  header (`:97`), closing F-06 for protected policies. Agency launches keep the owner-accepted scope (units copied from
  `AgencyConfigV3`).
- Upgrade-owner-gated instructions (`approve_community_snapshot`, new `revoke_community_snapshot`) use
  `assert_upgrade_owner` with the program/ProgramData pair (`community.rs:39`, `snapshot_revoke.rs:23`).
- `launch_atomic_v1` and its module are behind `#[cfg(feature = "devnet-v3-program")]` (`lib.rs:84`, `instructions.rs:26`),
  so they are absent from the Mainnet ELF.

### 4.2 Creator consent — OK

- `initialize_mint_automation_v3` requires `creator.is_signer` on Mainnet (`automation_v3.rs:36-37`) and verifies the
  creator against the program-owned policy (`:55`). Recipients are immutable thereafter (F-02 fixed for new records;
  Mainnet has no historical records because this is a fresh program).
- `authorize()` (`automation_v3.rs:66-86`): a creator-unsigned call needs the canonical automation record, binds
  categories 1-4 to the recorded recipient, and on Mainnet refuses categories 2-4 outright.
- `require_creator_for_uncapped_ops()` (`automation_v3.rs:90-95`) makes category 1 creator-signed on the token
  (`token_fees_v3.rs:238`, `:301`) and agency SOL (`agency_disburse_v3.rs:25`, `:60`) approve **and** disburse paths.
  An approval created with the creator's signature cannot later be disbursed without it.
- Protected SOL category 1 without a creator signature needs a creator+operator-configured non-zero
  `operations_automation_cap` (`protected_v3.rs:311-324`, configured at `:350-379` with both signers), the 1-hour review
  delay (`:293-297`) and the global daily cap (`:325`). The cap defaults to 0 (`:124`).

### 4.3 Removal of the automation review delay in `agency_disburse_v3.rs` / `token_fees_v3.rs` — justified

At the reviewed candidate neither file applies `AUTOMATION_WITHDRAWAL_REVIEW_DELAY_SECONDS`; only `protected_v3.rs:294`
does. I traced every creator-unsigned path through these two handlers on the Mainnet build:

| Category | Creator-unsigned outcome on Mainnet |
|---|---|
| 0, beneficiary 0 | Pays only to `creator` itself (`agency_disburse_v3.rs:75`, `token_fees_v3.rs:334`). |
| 0 beneficiary 1, and 5 | Pays only into the current authority's canonical `RewardVault` (token path: its canonical ATA, `token_fees_v3.rs:355`). Funds then need a reward cycle, which carries its own 1-hour delay. |
| 1 | Rejected by `require_creator_for_uncapped_ops`. |
| 2-4 | Rejected by `authorize()` (`automation_v3.rs:82-84`). |
| ≥6 | Rejected (`category < 6`). |

No creator-unsigned path in either file can send funds to a destination chosen by the hot key, so a guardian window would
add nothing there. The removal does not reopen F-01. Regression tests for this live in
`tests/protocol_guard/audit_regressions.rs` and `operations_review_delay.rs`, which ran (section 3).

### 4.4 Fund custody — OK

- Settlement dust: `policy_v3.rs`, `agency_policy_v3.rs` and `token_fees_v3.rs::settlement_custody` now subtract carried
  dust (`settled − Σpaid`) from the router balance before accepting a new collection, and require the router to still
  back the new dust after allocation. This stops already-settled dust from being counted again as a fresh collection.
  The unit tests at `token_fees_v3.rs:428-455` check the invariant `Σpaid + dust == settled`.
- Agency conversion credit is now folded into `paid_lamports` and `credit_base` in the same instruction
  (`token_convert_v3.rs`, `assert_credit_folded`). Settlement refuses `credit != credit_base`
  (`agency_policy_v3.rs:157-159`), so conversion SOL can no longer be counted twice.
- PumpSwap schema: the nonzero-creator pool is supported only with the exact `creator_vault` PDA at index 18
  (`buyback_v3.rs`, `token_convert_v3.rs`). The fee pair is now pinned as the last two accounts, account counts are
  checked per direction, and the post-creation user ATAs are re-validated (mint, owner, token program).
- Recipient guards that keep funds out of the router and its own vaults are unchanged.

### 4.5 Reward reserves after rotation (F-03) — OK

`InitializeRewardReserve`, `CreateRewardCycle` and `CreateRewardCycleToken` now derive the vault PDA from its stored
`vault.authority` (`reward.rs:44`, `:156`, `:223`) and authorize via `assert_current_router_authority` (`:56`, `:187`,
`:246`). PDA re-derivation from the account's own fields plus `bump = vault.bump` still proves a canonical program-owned
`RewardVault`. Commitments are bounded by `reserve.outstanding + total ≤ balance` (SOL: lamports minus rent, `:197-200`;
token: canonical ATA balance, `:233-253`). A rotated-out key fails the router check; the successor can allocate only
surplus. Migration (`:70`, `:89`) and `initialize_community_drop_from_reward_vault` (`community.rs:127-129`) stay bound
to the original authority, so historical surplus can be cycled but not reopened as a community drop. That is a liveness
gap, not a custody gap.

### 4.6 Snapshot remainder owner (`state.rs` layout) — OK for a fresh deployment

- `CommunitySnapshotApproval.remainder_owner: Pubkey` is appended (`state.rs:359`, `INIT_SPACE` 7×32+…). The
  approver (`app_owner`, proven upgrade owner) is recorded (`community.rs:61`). `fill_drop` takes the remainder owner
  from the approval, not from a caller account, and rejects default and `== protocol_authority` (`community.rs:230`).
  `close` pays only a token account owned by `drop.app_owner` (`:396`).
- `MintFeePolicyV3` gained `operations_automation_cap/withdrawn` (+16 bytes, `state.rs:62-67`) and
  `MintWithdrawalApprovalV3` gained `created_at` (+8). The protected extension therefore moves from offset 305 to 321;
  `mint-router-v3.js:126-183` decodes the 321/421-byte layouts. All three changes break deserialization of accounts
  created by older builds. That is irrelevant on a fresh ExUNA program, but it rules out reusing this source as an
  in-place upgrade of any existing Devnet deployment without migration.
- `revoke_community_snapshot` is upgrade-owner-only and refuses once the canonical drop PDA has ever held data
  (`snapshot_revoke.rs:23-34`), so the approval behind an opened, expired or closed drop cannot be swapped.
  It is denied to hot signing services (`server/signer-policy.mjs:26`).
- The selected identities keep upgrade owner `5Thg…6oi` distinct from the operator `Ahqt…yz95`
  (`config/mainnet-deployment-plan.json`), so the `!= protocol_authority` rule is satisfiable.

### 4.7 30-day community window — matches for the default, but is not a floor

`COMMUNITY_WINDOW_SECONDS` is now 30 days (`constants.rs:69`). Protected (non-agency) mints always use it
(`agency_rules_v3.rs:99-100`). Agency mints use the window copied from `AgencyConfigV3` at launch, which the router
authority can set anywhere in 300 s … 365 d (`agency_rules_v3.rs:37`, `:74-85`). See P3-1.

### 4.8 Other changes since the last reviewed candidate

- `REWARD_CYCLE_MIN_DELAY_SECONDS` dropped from 24 h to 1 h (`constants.rs:49`, commit `22379538`). This matches what
  the audit and the owner's F-04 acceptance describe, but it is a material change since the Hermes review (see P2-2).
- `Anchor.toml` no longer names a public cluster (F-11 hygiene).

## 5. Findings

No P1 finding against the ELF itself.

### P2-1 — Snapshot approvals need the upgrade-owner key, and the server is built to hold it

- `approve_community_snapshot` requires the program's upgrade authority (`community.rs:39-40`). The remainder now goes
  to that key (`community.rs:61`).
- `server/community-app-owner.mjs:8-13` loads a hot keypair from `FUNDED_COMMUNITY_APP_OWNER_KEYPAIR_FILE`, falling back
  to `FUNDED_ADMIN_OPERATIONS_SIGNER_FILE`. `server/community-auto-delivery.mjs:89` auto-signs approvals with it.
- The owner decision for F-05 keeps upgrade authority `5Thg…6oi` **offline**. On Mainnet, then, the automatic path
  can only either:
  - hold the upgrade key on the server, which contradicts F-05 and turns any server compromise into an arbitrary program
    upgrade (total loss of every vault); or
  - fail on-chain, because the operations treasury signer is not the upgrade owner. Every community drop then needs a
    manual offline approval inside the 30-day window.

This is not a defect in the ELF, but the contract change in this candidate creates the dependency. **Admission
condition:** on Mainnet, leave `FUNDED_COMMUNITY_APP_OWNER_KEYPAIR_FILE` unset or point it at nothing that is the upgrade
authority, and document the manual offline approval procedure. Or decide on a separate on-chain approver role in a later
release.

### P2-2 — The owner's F-04 record cites "capped amounts", but reward cycles have no cap

`docs/mainnet-owner-decisions-2026-12-06.md` accepts F-04/F-07 with "controls are the review delay, guardian
cancellation and capped amounts". On-chain, a reward cycle is bounded only by the vault's uncommitted balance
(`reward.rs:197-200`, `:252-253`). `guard.rs:10-11` explicitly exempts reward commitments from the daily cap. The only
controls are the 1-hour delay (`guard.rs:82-88`, `constants.rs:49`, down from 24 h at the last reviewed candidate) and
guardian cancel or pause. The guardian is listed as `offlineGuardian`. I am not re-opening the acceptance, but the
record should state the actual controls. A 1-hour window with an offline guardian needs a monitoring and on-call
arrangement that can actually cancel inside the hour, which belongs in the activation runbook.

### P3-1 — Agency community window is operator-configurable down to 5 minutes

`agency_rules_v3.rs:37` permits 300 s…365 d and `configure` (`:74-85`) needs only the router authority. The creator
implicitly accepts the config revision at launch, but holders do not see it. Since the remainder now goes to the upgrade
owner, the hot key gains nothing by shortening the window. Holders can still lose claim time. Consider a Mainnet floor
(for example, ≥ 30 days) in a later release, or check the revision's window off-chain before signing launches.

### P3-2 — Stale `app_owner` accounts in community open instructions

`InitializeCommunityDrop.app_owner` (`community.rs:81-82`) and `InitializeCommunityDropFromRewardVault.app_owner`
(`community.rs:122-123`) are still required accounts. Their `CHECK` comments still say equality with the authority is
enforced, but the handlers now ignore them. This is harmless, but it misleads client authors. Remove them or fix the
comments at the next ABI change.

### P3-3 — Remainder destination need not be a canonical ATA

`close` (`community.rs:386`, `:396`) accepts any token account of the mint owned by `drop.app_owner`, and anyone may call
it. Funds stay under the upgrade owner's control, so this is not a loss. It can scatter remainders across non-canonical
accounts, so the indexer should follow the `CommunityDropClosed` event.

### P3-4 — Historical-vault community drops stay bound to the former authority

After rotation, the successor can cycle a former vault's surplus (F-03 fix). However, `initialize_community_drop_from_reward_vault`
(`community.rs:127-129`) still seeds by the signing authority. A launch escrowed under the old key cannot open its
community drop after rotation. Document this in the rotation runbook.

### P3-5 — Token category-1 payouts do not count toward the daily cap

Creator-signed agency SOL category 1 calls `record_outflow` (`agency_disburse_v3.rs:115`). Token category 1
(`token_fees_v3.rs`) has no equivalent (the cap is lamport-denominated). With the mandatory creator signature this is
consistent with the design, but the daily cap does not bound total protocol outflow.

## 6. Owner-accepted policy check

| Policy | Code |
|---|---|
| F-04/F-07 reward trust accepted | Consistent, except the "capped amounts" wording (P2-2). |
| Program stays upgradeable | No code makes it immutable. Upgrade-owner-gated paths depend on ProgramData holding `Some(authority)` (F-05 unchanged). Consistent, except the server path in P2-1. |
| 15 SOL deploy cap | Not a contract property. ELF 1,149,776 bytes ≈ 5.84 SOL ProgramData rent per the evidence file's estimate. Plausible within the cap; refresh the quote before deployment. |
| Mint `7R4MP6…pump` | `mainnet-v3-program` enables `configurable-rich-assets` (`Cargo.toml:22`), so the primary mint/pool are runtime config set by the upgrade owner (`configure_rich_assets`), not compiled in. No contradiction in code. The value must be checked when the config is initialized. The CI capture replay against this pool (`cpi_buyback`/`cpi_conversion`) was **not** run here (needs live RPC captures). |

## 7. Not covered

- Exact-ELF Mainnet capture replay (`cpi_buyback`, `cpi_conversion` against the live `7R4MP6…pump` pool). These use
  read-only RPC captures and were left to contract CI.
- On-chain state, the upgrade authority on chain, signer custody, server deployment configuration.
- Unchanged code outside the diff was read only where a changed path depends on it.
- No fuzzing or formal verification.

## 8. Verdict

**Acceptable for Mainnet deployment review, with conditions.** The ELF is SHA-256 `f349aca6…6127e6e`,
1,149,776 bytes, built from `7a5993042b` / tree `91947437`.

- The ELF rebuilds byte-for-byte from clean source with the pinned toolchain. All 71 Mainnet VM tests pass against those
  exact bytes.
- The audit remediation does what `audit/VERIFICATION.md` claims:
  - F-01/F-02: creator consent on token and agency category-1 payouts and on automation records.
  - F-03: successor access to historical reward-vault surplus.
  - F-06: router co-signs protected policies.
  - F-08: remainder recorded at approval, plus the revoke path.
  - F-09: canonical ATAs for reward funding.
- Removing the review delay from the token and agency paths is safe, because no creator-unsigned path there can reach an
  operator-chosen destination.
- I found no P1 issue: nothing lets an unprivileged party or the hot key alone move funds outside the owner-accepted F-04
  reward-trust model.

Conditions before the deployment approval:

1. **P2-1:** the Mainnet server must not hold the upgrade-authority key for snapshot approvals. Record a manual offline
   approval procedure.
2. **P2-2:** correct the owner-decision record for F-04: reward cycles are uncapped. Confirm a guardian response
   arrangement that fits inside the 1-hour window.
3. The contract-CI exact-ELF capture replay against the current `7R4MP6…pump` pool, and the remaining gates in the
   evidence file (custody admission, funding within the 15 SOL cap, explicit deployment approval, live acceptance cases),
   stay open. This review does not satisfy them.

This is an AI second review, not a professional audit. It does not authorize deployment, signing or spending.
