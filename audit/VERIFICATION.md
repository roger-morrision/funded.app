# Audit verification and remediation — 2026-12-02

## Scope

Verified F-01–F-11 against current source and affected callers. The external audit targeted `c4524d306531ae0375ffe0af7a41be1eb2f2e37a`. This task began at `c9d985de88f81bbf317f51a938908e6c583129ca`; another session advanced HEAD to `4a953b8fed2c7085c82cf000ea2ded6995ff14f9` during the work. Existing server reward edits, external audit artifacts and other sessions' files were preserved. Remediation is local and uncommitted.

Used targeted source reads: CCE and code-review graph tools were unavailable. No `cce` executable was found, so index/savings could not run. Compiled SBF and executed local LiteSVM regressions using Rust/Cargo 1.97.1, cargo-build-sbf 4.1.0, platform-tools v1.54, pinned Anchor 1.2.0 and LiteSVM 0.17. Builds used the lockfile and a test-only Mainnet program identity. No private keys were read, public-network transactions sent, programs deployed or on-chain configuration changed. Production exposure and deployed binaries were not inspected.

## Finding verification

| ID | Verdict | Resolution / qualification |
|---|---|---|
| F-01 | Confirmed defect | **Fixed on Mainnet:** creator must sign category-1 approvals AND disbursements on protected/agency token paths and agency SOL. Neither old approvals nor elapsed delays bypass consent. Protected-SOL capped automation remains available. No token-denominated cap or account-layout change was invented. |
| F-02 | Confirmed defect | **Fixed for new Mainnet records:** creator co-signs immutable recipient setup. Builder accepts `cluster: 'mainnet-beta'` to include that signer. Existing records do not retroactively prove consent. Devnet signing behavior remains compatible. |
| F-03 | Confirmed defect | **Fixed for reward-cycle allocation:** historical vaults retain original PDA identity; current router authority authorizes reserve initialization and SOL/token cycle creation. Existing commitments stay in their original reserve and new allocations cannot exceed surplus. Former-authority, pause and delay checks remain. No fund-transfer/migration instruction was added. Historical community-drop opening remains old-authority-bound; default-only legacy-cycle migration is unchanged. |
| F-04 | Accurate trust risk; deliberate policy | **Not changed.** `guard.rs` and existing tests explicitly exempt funded reward entitlements from the administrative cap. A hostile hot authority can choose roots; delay and guardian cancellation remain the controls. Independent manifest approval, response requirements or different economics need a protocol decision. |
| F-05 | Accurate recovery limitation | **Not changed.** Unpause/configuration/rotation require upgrade-owner proof; rotation also needs the old operator. Immutability while paused can make claims unrecoverable; loss of the operator blocks ordinary rotation. Define recovery before renouncing upgrade authority. The upgrade owner can change the program while it remains upgradeable. |
| F-06 | Unsigned creation confirmed; exploit not demonstrated | Creator and mint sign creation. Platform launch readiness and finalized collection verification pass the expected split into `verifyMintPolicyV3Account`; `mint-router-v3.js` rejects differing rates. Settlement needs router authority. No new signature requirement was imposed on permissionless creation. This does not certify every alternate caller. |
| F-07 | Accurate trust boundary | **Documented, not claimed fixed.** Signer policy restricts programs/admin operations, not economic recipients or Merkle roots. Added an explicit comment. F-01/F-02 gates narrow those attacks; reward-root approval remains trusted. Snapshot revocation is denied to hot signing services. Independent economic validation remains necessary if the threat model requires protection from a fully compromised app. |
| F-08 | Recovery defect plus economic policy | **Unused-snapshot recovery fixed:** new `revoke_community_snapshot` requires the current upgrade owner and a canonical never-opened drop. Approval is closed/refunded and can be recreated correctly. Opened/expired/closed drops cannot be revoked. Hot-authority remainder ownership remains existing economic policy; changing it requires a chosen destination and compatibility design. |
| F-09 | Confirmed custody/liveness defect | **Fixed on V3 builds:** holder/community funding requires the reward vault's canonical ATA for quote mint and token program. Ordinary wallet token accounts remain supported. Prevents new stranding; does not recover existing noncanonical balances. |
| F-10 | Accurate, explicitly tested dependency | **Not changed.** Mainnet referrals require live creator consent. Delegation needs an authorization design and protocol decision. |
| F-11 | Maintenance/deployment concerns; mixed claims | Legacy Anchor.toml defaults and duplicated lock code are real. Absence of committed generated IDL/ELF is not itself a vulnerability. Built default/Devnet/Mainnet and standalone lock and tested both lock implementations. Use reviewed feature-specific build tooling, not unqualified `anchor deploy`. No live program IDs were guessed or changed; deployed equivalence/authorities remain unverified. |

## Changes and regression evidence

Production changes are in `automation_v3.rs`, `agency_disburse_v3.rs`, `token_fees_v3.rs`, `reward.rs`, new `snapshot_revoke.rs` with `instructions.rs`/`lib.rs` wiring, `mint-automation-v3.js`, and `server/signer-policy.mjs`.

Eight initial adversarial cases failed against freshly compiled original bytecode before production fixes: unsigned immutable setup; uncapped token/agency approvals and payments; non-ATA reward funding; inaccessible historical SOL/token surplus. The missing-historical-reserve case also failed against original bytecode. Snapshot correction failed against bytecode lacking the new instruction. Builder/signer regressions failed before adding creator signing and the deny entry.

New SBF tests cover both token-policy types and agency SOL; approval and payment consent independently; delay bypass; signed success and single-use receipt; rollback; both immutable setup policy types; holder/community non-ATA rejection and ATA success; historical SOL/token commitments plus surplus fully payable; reserve limits and stale-authority rejection; SOL pause; historical reserve initialization and duplicate protection; snapshot owner authentication, wrong PDA rejection, correction/reapproval, and opened-drop/tombstone protection.

Existing fixture setup now includes creator consent. The handoff negative case checks overcommit instead of rejecting all historical allocation. Added the missing Devnet feature gate to `tests/atomic_launch_v1.rs`: it otherwise prevented the Mainnet suite from compiling by importing an instruction deliberately excluded on Mainnet.

## Validation

| Check | Result |
|---|---|
| SBF builds: default, Devnet, Mainnet, standalone developer-token-lock | Passed |
| Entire Mainnet router suite | 79 passed, 8 explicitly ignored DEX snapshot tests, 0 failed |
| Mainnet protocol_guard subset (included above) | 25 passed, including 10 new tests |
| Focused Devnet library/account setup/escrow/bitmap/expiry/rent | 52 passed, 0 failed |
| Default router library | 4 passed |
| Standalone developer-token-lock account/custody suite | 4 passed |
| Node signer/setup/creator-consent tests | 11 passed |
| JavaScript syntax | 1,477 files checked |
| Source-size budgets and git diff whitespace | Passed |

The eight DEX tests require finalized external fixtures and were not forced to run using fabricated substitutes. Existing compiler warnings remain (ambiguous re-exports/unused items). Initial broad runs exposed the missing test feature gate and fixture environment requirements for the standalone-lock binary and Node; those were corrected/provided for the successful run. Full logs are in `verification/`.

## Reproduction

From `contracts/funded-fee-router`, with the pinned toolchain:

```sh
# Dedicated public TEST identity; never deploy these audit artifacts.
export FUNDED_MAINNET_PROGRAM_ID=7YttLkHDoHQan2VGfTzu6mRBLwBv9ziX41WDdHC7Kq5W
cargo build-sbf --manifest-path programs/funded-fee-router/Cargo.toml --features mainnet-v3-program --tools-version v1.54 --no-rustup-override --sbf-out-dir /tmp/audit-mainnet -- --locked
cargo build-sbf --manifest-path programs/developer-token-lock/Cargo.toml --tools-version v1.54 --no-rustup-override --sbf-out-dir /tmp/audit-lock -- --locked
export FUNDED_ROUTER_TEST_SO=/tmp/audit-mainnet/funded_fee_router.so
export LEGACY_DEVELOPER_LOCK_TEST_SO=/tmp/audit-lock/developer_token_lock.so
# Node must be on PATH for the real daily-bonus manifest fixture.
cargo test --locked -p funded-fee-router --features mainnet-v3-program
```

Use separate bytecode output paths for default/Devnet and set `FUNDED_ROUTER_TEST_SO` to match the host test features. Commands build/test only; they do not authorize a release.

From repository root:

```sh
node --test tests/security/automation-creator-consent.test.mjs tests/security/signer.test.mjs tests/mint-automation-claim-setup.test.mjs
node scripts/check-source.mjs
node scripts/check-source-size.mjs
git diff --check
```

## Integration and release limits

Mainnet immutable automation setup must use `cluster: 'mainnet-beta'` and creator co-signing; the builder default remains Devnet. Token/agency operations now require the creator on Mainnet, even with an existing record/approval. This intentionally restricts automation until those paths have creator-granted caps/delegation.

For historical allocation, derive the vault with its **original** authority and reserve/cycle/payment with that vault; sign reserve initialization/cycle creation with the **current** router authority. Keep existing reserve liabilities. Automated workers still default to new-authority vaults: this enables targeted historical allocation, not automatic surplus discovery/reconciliation. Historical community opening and default-only legacy migration are unchanged.

`revoke_community_snapshot` has no arguments. Ordered accounts: writable signing upgrade owner; writable approval PDA; read-only canonical drop PDA; read-only executable program; read-only ProgramData. Discriminator: first eight bytes of SHA-256(`global:revoke_community_snapshot`). Use only before a drop has ever opened, then submit a separately reviewed corrected approval. Refresh generated IDLs/client interfaces before rollout. The unsigned shape is exercised by SBF tests; no live admin flow was executed.

Independent read-only review found no actionable security defect in the changes and confirmed the remaining qualifications. This is targeted remediation, not a complete audit, proof of safety or verification of a live deployment. F-04/F-05/F-07 and remainder/referral policies remain Mainnet release considerations.
