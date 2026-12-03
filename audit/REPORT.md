# Security audit: funded-fee-router and developer-token-lock

Static source review only. No code was compiled or executed, no test was run, and no deployed binary was inspected.
Nothing here is proof of safety.

## 1. Executive assessment

Overall the programs are carefully built. I found no way for an unprivileged attacker to steal or mint funds. I did not
confirm any critical or high-severity exploit.

- All Merkle claim paths are bound to a per-recipient receipt PDA.
- Mainnet outflows sit behind a pause, a daily cap, a review delay and a guardian.
- Token CPIs check actual balance deltas.
- The program IDs are hard-gated in `build.rs`.

The risk is concentrated in one place: the hot `router authority` key. The Mainnet guard was designed to bound that key,
but I found two ways the bounds are weaker than their comments and tests suggest. One incident-response path also
strands funds.

Release blockers for a Mainnet program launch:

- **F-01**: the Mainnet limits on category-1 withdrawals are not applied to token-denominated or agency policies.
- **F-03**: authority rotation permanently strands uncommitted reward-vault funds.
- **F-04 and F-05**: owner decisions are needed; they are listed in section 8.

Current exposure: Mainnet (richpad.fun) runs in "non-program" mode per `CLAUDE.md`, so none of these programs holds user
funds there today. Whether anything is deployed on Devnet or Mainnet could not be checked.

| ID | Severity | Confidence | Title | Status |
|---|---|---|---|---|
| F-01 | Medium | High (code reading) | Mainnet category-1 automation limits not enforced on token and agency paths | New |
| F-02 | Medium | High | Automation record is created by the hot key alone and is immutable | New (related to prior finding 2) |
| F-03 | Medium | High (existing test confirms blocked paths) | `rotate_authority` permanently strands uncommitted reward-vault funds | New |
| F-04 | Medium (trust) | High | Reward cycles are uncapped by the guard; only a 1h delay and a guardian protect them | Partially fixed vs. prior finding 2 |
| F-05 | Medium (design) | High | Pause, rotation and guard config depend on a live upgrade authority; "make immutable" bricks them | New |
| F-06 | Low | Medium | Protected policy creation does not require the router authority's signature | New / hypothesis |
| F-07 | Low | High | Signer policy does not bind economic arguments of router instructions | Partially fixed vs. prior finding 1 |
| F-08 | Low | High | Community drop: remainder goes to the hot key; approval is one-shot | New |
| F-09 | Low | High | Token disbursement does not require canonical ATAs | New |
| F-10 | Info | High | Referral categories need a live creator signature on Mainnet (liveness) | New (design) |
| F-11 | Info | High | Deployment hygiene: Anchor.toml IDs, no IDL or ELF in repo, duplicated lock code | New |

## 2. Audited revision and scope

- Branch `codex/devnet-claim-remediation`, HEAD `c4524d306531ae0375ffe0af7a41be1eb2f2e37a`, read from `.git/HEAD`.
- Working-tree state is **unknown**. `git` is not on PATH, so I could not tell whether the tree is dirty. Files were
  read as they sat on disk on 2026-12-02, so uncommitted edits are included.
- Toolchain **not available**: `rustc`, `cargo`, `anchor`, `solana` and `node` are all missing from this shell. Pinned by the
  repo: Rust 1.97.1 (`rust-toolchain.toml`), anchor-lang/anchor-spl `=1.2.0`, litesvm 0.17.
- Read in full:
  - `developer-token-lock/src/lib.rs`
  - `funded-fee-router/src/{lib,state,constants,developer_escrow}.rs`
  - Instructions: `reward`, `guard`, `rotate`, `initialize`, `protected_v3`, `automation_v3`, `policy_v3`, `buyback_price`,
    `rich_assets`, `community`, `agency_disburse_v3`, `allocation_remainder`, `atomic_launch_v1`
  - `build.rs`
- Read in part:
  - `buyback_v3` (all handler code; unit tests skimmed)
  - `token_convert_v3` (lines 150-410)
  - `token_fees_v3` (lines 60-454)
- Off-chain code read: `server/signer-policy.mjs`, `server/price-signer-review.mjs`, `community-merkle.js` (leaf and pair
  hashing), `scripts/mainnet-setup-unsigned.mjs` (grep only).
- Not read: see `COVERAGE.md` section 3.
- Prior audits read **after** the source review: `docs/security/vault-audit-2026-11-16.md` and
  `docs/audit-fixes-2026-11-19.md`.
  - The second is about web-app performance and UI. It contains nothing about the programs.

## 3. Architecture and trust model

| Role | Key | Power |
|---|---|---|
| Upgrade owner | wallet that holds the loader upgrade authority | Replaces the program. Needed to: `initialize`, `rotate_authority`, `configure_protocol_guard`, unpause, `configure_buyback_price_signer`, `approve_community_snapshot`, bootstrap `configure_rich_assets`. |
| Router authority ("hot operator") | one key in the 74-byte router header (`[41..73]`) | Signs almost every operational instruction: settle, approve and disburse withdrawals, create or expire reward cycles, open community drops, buyback, convert, init automation records, init token ledgers. |
| Guardian | key in guard header | Pause only; cancel unpaid reward cycles. Cannot unpause. |
| Price signer | `BuybackPriceConfig` PDA | Co-signs buybacks and (Mainnet) conversions. It is a plain signature on the whole transaction. The program binds no price to it; the off-chain service decides. |
| RICH asset authority | `RichAssetConfig.authority` | Chooses the primary buyback asset and its pool. |
| Creator | per mint | Signs category 1-4 approvals and disbursals. Without their signature the automation record is used instead. |
| Anyone | none | Claims Merkle rewards, pays rent, expires or closes community drops. |

Custody:

- Fee SOL lands in `MINT_ROUTER_V3` PDAs, then `settle` splits it into seven or eight system-owned category vault PDAs.
- Category 0 (creator-directed) and 5 (community) go to a `RewardVault` PDA, `[reward-vault-v1, authority, mint]`.
- Category 6 is spent only by buyback and burn.
- Tokens follow the same shape through `token_fees_v3`.

Mainnet build (`mainnet-v3-program`):

- Excludes the unprotected routes (`initialize_mint_v3`, `disburse_mint_v3`) and the Devnet-only bitmap, atomic-launch and QA
  recovery code.
- Adds the guard and the per-mint operations automation cap.

## 4. Findings

### F-01: Mainnet category-1 automation limits are not enforced on token and agency paths (Medium, new)

**Where.**
- `protected_v3.rs:290-323`: the SOL path enforces both a 1h review delay and a per-mint `operations_automation_cap` plus the
  daily cap.
- `token_fees_v3.rs:352-367`: applies only the 1h delay. The file has no `record_outflow` and no cap at all.
- `agency_disburse_v3.rs:96-115`: applies the delay and the daily cap (line 115). The per-mint cap is never read.
  `ConfigureOperationsAutomationCap` only accepts a `MintFeePolicyV3`.

**Root cause.** The cap was added to one of three category-1 payout paths. The comment at `protected_v3.rs:342-346` says
zero means "no automation bypass", but that holds only for protected SOL policies.

**Attack (compromised or malicious router authority key).**
1. For any mint without an automation record, call `initialize_mint_automation_v3(recipients=[attacker,...])`
   (`automation_v3.rs:32`). No creator signature is needed (see F-02).
2. Call `approve_protected_token_withdrawal_v3` or `approve_agency_withdrawal_v3` for category 1 with the attacker recipient.
   `authorize()` accepts the record when `creator` has not signed.
3. Wait one hour (`AUTOMATION_WITHDRAWAL_REVIEW_DELAY_SECONDS`).
4. Call the matching disburse instruction.

**Impact.**
- Token path: the full settled category-1 token budget of every affected mint. There is no cap of any kind.
- Agency SOL path: category-1 SOL up to the global daily cap per day.
- Defence: the guardian can pause within the hour. Pause blocks `assert_current_router_authority`, which every one of these
  calls uses.

**Verification.** Source reading only. Nothing run. A grep for `record_outflow|operations_automation` over
`src/instructions` confirms the gap.

**Fix.**
- Apply the same `ops_cap > 0` rule to the token and agency paths. Move `operations_automation_cap` somewhere both policy
  types can share, or add it to the agency policy extension.
- Add an equivalent per-token daily cap, or disable creator-unsigned token category-1 payouts on Mainnet.

**Regression tests.** On a Mainnet-feature build, create a policy with cap 0, an automation record and an approval older than
1h. Each of `disburse_protected_mint_token_v3` and `disburse_agency_mint_v3` for category 1 without a creator signature must
fail with `OperationsAutomationCapExceeded`. Assert the same with a cap smaller than the amount.

### F-02: The automation record is created by the hot key alone and cannot be changed (Medium, new)

**Where.** `automation_v3.rs:17-56` and `authorize` (62-82).

**Root cause.**
- `initialize` needs only the router authority.
- The record fixes four recipient addresses forever. It is a one-shot `init` PDA keyed by mint.
- The creator never signs it, and there is no instruction to replace or close it.
- `configure_operations_automation_cap` (`protected_v3.rs:361`) takes the creator's signature, but the creator is consenting to a
  cap, not to the recipient.

**Impact.** A compromised or malicious key can plant its own recipient in a mint's record before the creator opts in. That mint
then pays category-1 funds to the attacker as soon as the creator sets a non-zero cap, or at once on the F-01 paths. The creator
cannot repair or revoke it. A mistaken record has the same effect.

**Fix.**
- Require the creator's signature on `initialize_mint_automation_v3`, or add a creator-signed `revoke_automation`.
- If the on-chain design says the platform chooses ops recipients, make that explicit in the creator's consent and display it.

**Regression test.** `initialize_mint_automation_v3` without the creator's signature must fail. A creator-signed close must
remove a bad record, after which payouts need the creator's signature again.

### F-03: `rotate_authority` strands uncommitted reward-vault funds (Medium, new)

**Where.**
- `reward.rs:18` and `42`: the vault PDA is `[reward-vault-v1, authority, mint]`.
- `reward.rs:149-186`: `create_cycle` needs `has_one = authority` (the signer is the vault's stored authority) **and**
  `assert_current_router_authority(signer)`.
- `rotate.rs:43-77`: rotation changes only the header, not any vault.

**Root cause.** After rotation, no single key satisfies both conditions for the old vault.
- The old key fails `assert_current_router_authority`.
- The new key fails the vault PDA seeds and `has_one`.
- `initialize_reward_vault` would create a different vault for the new key.

Payouts of cycles created earlier still work, as does `expire_reward_cycle` and cancel. Nothing can commit new funds from the old
vault, and `initialize_community_drop_from_reward_vault` (`community.rs:177`) also requires `reward_vault.authority ==` the signer.

**Evidence.** `tests/protocol_guard/operator_handoff.rs:60-61` and `74-76` already assert that neither the old key nor the
successor can create a cycle on the old vault. The test does not assert on the stranded balance. See
`audit/poc/rotation_strands_reward_vault.rs` (not run).

**Impact.** Any SOL or token balance in a reward vault beyond its outstanding cycle commitments becomes permanently
unspendable at the first rotation. That is every mint's pending holder, X and community budgets, and exactly the incident-response
scenario the rotation exists for. Those funds can only be reclaimed by an upgrade of the program.

**Fix.** Either key reward vaults on a fixed ("genesis") authority independent of the current router authority, or add an
upgrade-owner-gated `migrate_reward_vault` that re-points `vault.authority`. Document the migration in the rotation runbook.

**Regression test.** After a rotation, a cycle must be creatable over the pre-rotation surplus by the successor. The PoC asserts
the current, failing behaviour.

### F-04: Reward cycles are uncapped by the guard (Medium, trust assumption)

**Where.** `reward.rs:176-215`, `guard.rs:80-87`, `guard.rs:194-210`, `constants.rs:44-49`.

**Facts.** The header comment says reward commitments "never consume" the daily cap. A new cycle needs only
`payout_at >= now + 1h`, any Merkle root, and `total <= vault balance - outstanding`. Funds then move to anyone who proves a leaf.

**Attack with a compromised key.** Create a cycle whose root pays the attacker the entire uncommitted reward vault, wait one hour,
claim. The guardian must notice and call `cancel_reward_cycle` or `set_protocol_pause` inside the hour.

**Impact.** Up to the full reward-vault balance of every mint (holder, X and community shares). The attack needs the hot key plus
guardian inattention for one hour, so I did not rate it higher. The mitigation is operational: alerting on
`RewardCycleCreated` and a guardian on-call under one hour. This is the intended design, and it is the main reason F-01 matters.

**Other direction.** The guardian can cancel any cycle at any time, even after `payout_at`, and a pause blocks every user claim
(`guard.rs:72-78`). Users' entitlements depend on the guardian and the upgrade owner behaving.

**Fix options.** A stricter delay for large cycles (for example 24h as the first audit suggested), a per-cycle share cap, or
a Merkle root that the creator or upgrade owner co-signs.

### F-05: Pause, rotation and guard configuration need a live upgrade authority (Medium, design)

**Where.** `rotate.rs:18-29`, `guard.rs:138-175`, `buyback_price.rs`, `community.rs:37-40`, `rich_assets.rs:56`.

**Facts.**
- `assert_upgrade_owner` requires `ProgramData` to hold `Some(authority)` (byte 12 == 1). Every one of the instructions above
  depends on it.
- The 2026-11-16 audit recommends making the program immutable once stable.

**Impact.**
- If the upgrade authority is set to `None` while the protocol is paused, it can never be unpaused. All reward claims are frozen
  for good, because `check_reward_payout` requires the router not to be paused.
- Rotation also needs the old operator's signature, so a lost (not compromised) operator key can never be rotated.
- An immutable program can no longer change the guardian, daily cap or price signer.

**Fix.** Decide the policy before deployment. At minimum, test that the program cannot be made immutable while paused, or let
the guardian unpause after a long timeout. Add a recovery path for a lost operator that needs the upgrade owner plus the guardian.

### F-06: Protected policy creation does not require the router authority's signature (Low, hypothesis)

**Where.** `protected_v3.rs:77-128`: `authority` is `UncheckedAccount`. It is compared with the router header's current authority
by address only.

**Fact.** The creator and the mint keypair sign. The creator therefore chooses `protocol_units` (any split of the 20% protocol
share, `category_targets`) and `directed_units` (the 80%).

**Impact.** Depends on off-chain gating. A creator can build a policy that gives the protocol 0% operations and referral share
and 2,000,000 units to categories the creator can influence. If the platform later settles fees into that mint's router, its
revenue split differs from the intended one. I did not review the server to confirm whether it ever settles a mint whose policy
it did not create. The buyback reviewer only asserts `protocolUnits[5] === 500000`
(`server/price-signer-review.mjs:110`).

**Fix.** Require the router authority as a `Signer`, or assert the exact units on-chain.

### F-07: The signer policy does not bind economic arguments (Low, partially fixed)

**Where.** `server/signer-policy.mjs:18-21`, `77-85`.

**Facts.**
- The comment says the rules "hold even if the web app is fully compromised".
- Only router administration instructions are denied: rotate, repair, price-signer, guard, pause, cancel, rich assets.
- Every other router instruction is allowed for a payout key, with any recipient, Merkle root or automation record, so the
  F-01, F-02 and F-04 attacks pass the signer.
- Token programs are filtered only for `SetAuthority` (data[0] == 6). `Approve`, `CloseAccount` and transfers are allowed.
- `systemOutflow` ignores `CreateAccountWithSeed` and Allocate types, though the optional `simulatedOutflow` may cover them.

**Impact.** This is the first audit's "signer isolation" fix, and it addresses key custody but not authorisation. An attacker
who controls the app can have the service sign hostile router instructions, so the on-chain guard is the only limit. Adjust the
documentation, or add instruction-aware checks for `create_reward_cycle` (root registered in the database), approvals and
`initialize_mint_automation_v3` (recipient allowlist).

### F-08: Community drop remainder and approval (Low, new)

**Where.** `community.rs:387-418` and `37-61`.
- `close` sends all leftover tokens, after expiry, to a token account owned by `drop.app_owner`. `fill_drop` forces
  `app_owner == protocol_authority`, which is the hot key. Anyone may call `close`, so the destination is fixed but is the
  hot key rather than a treasury.
- `approve_community_snapshot` creates a one-shot PDA keyed `[authority, mint]` with no revoke. A wrong approval (bad root or
  hash) blocks that mint's community drop for that authority, because `init` cannot run twice.

**Fix.** Send the remainder to a creator or treasury address stored at approval time, and add an upgrade-owner-gated revoke.

### F-09: Token disbursement does not require canonical ATAs (Low)

**Where.** `token_fees_v3.rs:281-286`: `vault_token` and `recipient_token` need only the right mint and `token::authority`.
`create_reward_cycle_token` (`reward.rs:232-235`) accepts only the reward vault's **ATA**.

**Impact.** An operator mistake or abuse can move holder or community tokens into a non-ATA token account owned by the reward
vault, where they can never be committed to a cycle or paid. This needs the router authority and the owner of that account to
cooperate with the transfer destination (attacker-created accounts can be given the vault as owner). No theft path found.

**Fix.** Require the recipient token account to equal the ATA of `recipient_owner` for category 0/5.

### F-10: Referral budgets need a live creator signature on Mainnet (Info)

`automation_v3.rs:78-80` rejects automation for categories 2-4 on Mainnet. Paying referral entitlements then requires the
creator to sign each disbursal. An absent creator permanently stalls referrers. This is a documented decision (see
`tests/protocol_guard/referral_consent.rs`), but it is a liveness dependency.

### F-11: Deployment hygiene (Info)

- `Anchor.toml` lists the legacy ID `61EQ3onu...` for devnet, but the actual Devnet build uses `9H1r2nTZ...` or a configured ID
  (`lib.rs:15-20`). `anchor deploy` from this directory would deploy the feature-less legacy build to Devnet using
  `~/.config/solana/id.json`.
- `build.rs` rejects reusing these IDs for Mainnet. That is good.
- No IDL JSON, ELF or `target/` directory is checked in, so client layouts could not be compared with built output. The clients
  hand-encode discriminators and offsets (for example `server/price-signer-review.mjs:22`, `180-182`).
- Deployed-binary equivalence is not evidenced. `docs/mainnet-contract-review-2026-11-22.md` records ELF hashes for isolated
  Devnet fixtures only.
- The developer lock exists twice: the standalone `developer-token-lock` (fixed 12h, ID `EPywNBhX...`) and the in-router copy
  (6/12/24/48h). The code is almost identical, and fixes can drift. The standalone program's upgrade authority is unknown.

## 5. Developer token lock review

Both implementations are the same; no vulnerability found.
- Mint must have no mint authority, no freeze authority, Token-2022 only, and only `MetadataPointer` or `TokenMetadata`
  extensions. This excludes transfer fee, hooks, permanent delegate, pausable and default-state extensions.
- The pre-created vault ATA must have no delegate or close authority; the actual received amount is checked after the
  transfer.
- The release is permissionless, goes only to the creator's ATA, is once-only (`released_at`), and checks balance deltas.
- Observations (not findings):
  - Unsolicited tokens sent to a lock vault are unrecoverable.
  - The cap is 20% of current supply per (mint, creator), so several wallets can lock more in total.
  - Any "locked" claim in the UI must check the lock PDA and that the vault balance is at least `lock.amount`.

## 6. Prior findings (`docs/security/vault-audit-2026-11-16.md`)

| # | Claim | Fresh status |
|---|---|---|
| 1 | Web app holds authority and treasury keys | Not assessed here (off-chain deployment). `signer-policy.mjs` shows a signer-service design now exists. See F-07 for what it does not cover. |
| 2 | Hot key can create any cycle, no delay | Partially fixed: 1h delay, guardian cancel (`guard.rs`). Still uncapped (F-04). Approvals via automation are bounded on SOL protected path only (F-01). |
| 3 | No pause or cap | Fixed for Mainnet build (`guard.rs`), with the gaps in F-01 and F-04. Devnet and legacy builds still have none. |
| 4 | Conversion has no price signer | Fixed on Mainnet: `split_price_signer` (`guard.rs:92-103`, `token_convert_v3.rs:216`). Not required on non-Mainnet builds. |
| 5 | Upgrade authority unconfirmed | Unverified here. `verifiedProgram` in the price-signer service checks it against an allowlist. See F-05 for the immutability tension. |
| 6, 7 | Admin withdrawal caps, monitoring | Off-chain; not reviewed. `signer-policy.mjs` has treasury caps (10 SOL per tx, 20 SOL per day by default). |
| 8 | Agency and bonus paths | Agency disbursal reviewed (F-01). Daily-bonus paths not reviewed. |

`docs/audit-fixes-2026-11-19.md` covers web performance and UI only; no on-chain claims to verify.

## 7. Tests performed

- None executed. No toolchain on the audit machine.
- Existing tests were **read**, not run, to see what is already asserted:
  - `operator_handoff.rs`
  - `reward_cycle_expiry.rs`
  - the unit tests in `buyback_v3.rs`, `allocation_remainder.rs`, `token_fees_v3.rs` and `atomic_launch_v1.rs`
- Static checks of invariants:
  - `allocate_increment` conserves value: sum(increments) = delta + (old remainders - new remainders)/T, and `new_dust >= 0`.
  - Reward claim: leaf is `domain || cycle_id || recipient || asset || amount || index`, all fixed width. Internal nodes hash
    64 bytes, leaves a different length, so a leaf cannot pass as an internal node. The JS `community-merkle.js` encoding matches
    the on-chain community leaf. I did not diff `reward-merkle.js`.

## 8. Coverage gaps and unresolved questions

- No compiled or run test. Every finding is from reading code. The one PoC is uncompiled.
- Deployed binaries, upgrade authorities and on-chain state were not inspected.
- Unread or only partly read areas are listed in `COVERAGE.md` section 3.
- Open questions for the owners:
  1. Is making the program immutable intended (F-05)?
  2. Is the creator expected to know the automation recipients (F-02)?
  3. Who runs the guardian and what is the response time (F-04)?
  4. Does the server ever settle a mint it did not create the policy for (F-06)?

## 9. Release blockers and residual trust

Blockers before enabling the router on Mainnet:
1. F-01 (enforce the cap on token and agency paths).
2. F-03 (reward-vault migration on rotation).
3. Decisions on F-04 and F-05, plus a compiled and executed test run on the Mainnet feature build.
4. A deployed-binary hash check against a reproducible build, and confirmation of the upgrade authority.

Residual trust assumptions that remain even after those fixes:
- The upgrade owner can replace the program, change the guardian and daily cap, and unpause.
- The hot key can create reward cycles that the guardian has one hour to cancel.
- The guardian can freeze all claims.
- The price signer and its off-chain service decide buyback prices.
- The RICH asset authority decides the buyback target.

## Status update (owner decisions)

- F-04: risk accepted by the owner.
- F-05: resolved by policy. Programs stay upgradeable. The upgrade authority must never be renounced and should be held by a multisig. Guard tests: `tests/security/upgradeability-policy.test.mjs`.
- F-07: fixed in the signer (token delegation, automation recipients, reward roots, seeded account creation). Tests in `tests/security/signer.test.mjs`.
- F-08 (remainder): fixed in source, not yet compiled. `CommunitySnapshotApproval.remainder_owner` records the approving upgrade owner. The drop's remainder goes there instead of to the hot key. The approval account grew by 32 bytes. Approvals created before this change have the old layout.
- F-06: owner chose a server co-sign without changing the browser launch flow. Not implemented; see the open question in the chat summary.
- F-10: explained to the owner, awaiting a decision.

- F-06 scope decision (owner, accepted as-is): the authority signature covers `initialize_protected_mint_v3` only. The agency paths (`initialize_agency_mint_v3`, `launch_atomic_v1`) are not exposed to the F-06 attack: `initialize_mint` copies `protocol_units` from the on-chain `AgencyConfigV3` (changeable only by the router authority), requires the config revision to be current, and allows the creator only to split their own 80% (directed units total exactly 8,000,000) and choose the agent mask. The authority account is still checked against the router's stored authority. Extension to agency launches was built and measured, then reverted: a required authority signature adds about 95 bytes (64-byte signature slot plus moving the authority from the lookup table to static keys), and every real-receipt atomic packet then exceeded the 1,176-byte wallet budget (1,190 to 1,424 bytes), so no single-approval launch would fit. Revisit only after the atomic launch transaction is made about 100 bytes smaller.
- F-06 (option A, implemented, not compiled or run): `initialize_protected_mint_v3` now requires the router authority as a `Signer`. The browser builder marks it as a signer. After the wallet signs, `launch-executor.js` asks `POST /api/launch-router-cosign` (new, Devnet only) for the authority signature over the exact approved message. The server (`server/launch-router-cosign.mjs`) signs only if the authority is used by exactly one instruction, that instruction is the router initialization for the configured program and mint, the creator is the fee payer, and the protocol units equal the published fee policy. Tests: `tests/security/launch-router-cosign.test.mjs`. Rust test callers were updated to sign with the operator.
- F-10 decisions (owner): referral claims expire 30 days after the settlement that created them; unclaimed amounts stay with the app operations wallet; no reclaim path; notice in the referral UI and terms before the rule takes effect. Not implemented yet.

- F-10 (implemented, not run): `server/referral-entitlement-expiry.mjs` defines the 30-day window from the collection's `recordedAt`. It is enforced only after `FUNDED_REFERRAL_EXPIRY_EFFECTIVE_AT`. The recipient claim route (`v3-reward-funding.mjs`) returns 410 for an expired referral reward, after letting any already-signed claim finish. The referral list marks rewards `expired` and shows `expiresAt`. The Referrals page, the index note and the Terms (now version 1.3) show the rule. No funds move: the SOL was never leaving the operations wallet. Tests: `tests/referral-entitlement-expiry.test.mjs`.
