# Remaining work and parallel-chat handoff

Snapshot: 15 December 2026. Refresh ownership with the coordinator before editing: this is an active, changing checkout.

Coordinator chat: **Fix Devnet and Mainnet flows**.

- Thread ID: `01a2784f-e70d-74a2-a2af-b9d00e88fe73`
- Codex host: `local`
- Project: `C:\Data\funded.app`
- Baseline commit: `36eecb2d0e5ee009d41b1ace2769325591f0f95d`
- Coordinator working branch: `codex/devnet-functional-recovery-20261215`
- Current integrated checkpoint: `4c607b40`. Obtain the latest checked SHA before editing. The previously verified image is still tied to `18fb2411c00fb2206c3011b5b8fe09b221a95ddc`; newer runtime work requires a new build and qualification. Local main remains18fb. The earlier full regression checkpoint4569b6ec is historical evidence.
- Required order: finish and genuinely verify Devnet first; Mainnet follows.

## Paste this into each new chat

```text
Work on C:\Data\funded.app. Read docs/remaining-tasks-parallel-handoff-2026-12-15.md first.
Take workstream W__ only. Coordinate with the existing chat “Fix Devnet and Mainnet flows”, thread 01a2784f-e70d-74a2-a2af-b9d00e88fe73, host local.
I authorize coordination/status messages to that coordinator chat. Send your proposed task and exact file ownership before editing; wait for its acknowledgement if those files are already owned.
Use an isolated codex/ branch/worktree. Obtain the coordinator's current checked source SHA before implementing against shared interfaces; do not start from the old baseline alone. If it has additional uncommitted required changes, request its current overlay/snapshot too.
Preserve all existing work. Do not reset, clean, delete worktrees, change credentials, deploy, activate Mainnet or move live funds. Do not weaken existing custody, source, signature, budget or native-proof guards.
Read the repository AGENTS.md and applicable skills. CodeGraph and CCE were unavailable in the coordinator environment; use targeted searches if unavailable here too.
Implement the assigned missing integration, meaningful positive/negative/recovery tests, and exact ownership/proof checks. Use real available project configuration; never invent approvals, owner identity, provider delivery, funded cohorts or acceptance receipts.
Return changed files, exact tests/results, source base/patch or commit, remaining blockers, and integration instructions. Keep synthetic engineering tests distinct from actual on-chain/live acceptance.
```

## Current session owns these — do not duplicate

| ID | Current owner | Remaining closeout |
| --- | --- | --- |
| C1 | `devnet_launch` | ATA/rent, Token-2022, ticker retirement and expired browser approval fixes passed focused and combined native verification. Live acceptance remains separate; do not duplicate these changes. |
| C2 | `funding_history` | Implemented keeper/settlement/funding/direct withdrawals and expired **unsigned, never-reserved** preview successors passed combined native verification. Old originals remain retained; signed/reserved/uncertain work cannot be replaced. Live acceptance remains separate. |
| C3 | UI agents / Coordinator | Standard per-collection claims, authoritative `claimMode`, vault successors and explicit saved-trade resume passed focused checks and the full 31-case browser layer. Affected layouts were checked at 320/390/900/1280px. Live wallet journeys remain open. |
| C4 | `trade_reconciliation_parallel` | Private receipt backfill, protected scan coverage, no-send GET reconciliation, explicit interrupted-reservation resume and pre-dispatch session recheck passed independent review and combined native verification. Live acceptance remains separate. |
| C5 | Coordinator | Candidate image and independent stopped-image audit passed for revision `18fb2411`; the inactive canary bundle is rendered. Remaining: persistent public per-mint metadata hosting, actual host signer mounts/identity and four-role provisioning, restore rehearsal, concrete owner/operator approval and live canary receipts. Local dummy-key mount checks do not qualify actual host keys. |
| C6 / W9 | External chat `01a278f1-81dc-7e71-a92d-3c79b44c3613` | Recovery/diagnostic and bounded Vite fixture repairs are integrated; earlier 2,530 local security and 143 native cases passed. W9 independently verified the corrected candidate's 1,900 raw Git runtime files, browser identity, compiled funded.vip origin and base layers. W9 is complete and stopped by the user; do not assign more W9 work. C5 owns remaining new-release qualification and live acceptance. |

Frequently edited shared files are reserved to this session: `server/custody-*.mjs`, `server/devnet-generation-*.mjs`, `server/postgres/*.mjs`, `db/devnet-isolation.sql`, `server/app-custody-runtime.mjs`, `server/custody-resident-service.mjs`, selected custody routes, `src/features/shared/wallet-claim.js`, Claim All controllers, launch recovery helpers, and maintained test/census inventories. Propose changes to these as isolated patches after ownership agreement.

## Integrated engineering checkpoint, 15 December

Runtimef20f615c passed the combined12-case required native run (paired8, community1, private quote/outbox3), with all5cleanup confirmations. It also passed424unit tests (419required),4source tests, source-size2541 and physical-writer census381 with unchanged classifications. These are scoped local results using actual isolated PostgreSQL/mounts/HTTP and synthetic RPC/account codecs, not validator execution or genuine live acceptance. The earlier separate central SQL22/22 also passed; overlapping counts must not be summed as unique acceptance cases.

| Lane | Integrated work | Still open |
| --- | --- | --- |
| C5 | Immutable signed public metadata archive/GETHEAD server, reviewed recovery fixes, local15/15 and Linux10/10. | Concrete Cloudflare metadata-path/operator change (current logged origin is app:8787), persistent public publication, new candidate image, actual approved roles/mounts, liability/restore and bounded genuine canary. |
| W1 | Receipt paging on all three surfaces; session-scoped creator/referral private intake and browser approvals; original-only recovery; versioned worst-case ATA recreation rent and exact prefund CPI proof. | Fresh paired launch and X funding/payment, full server startup and genuine wallet/validator acceptance. Signed uncertain originals remain held for recovery. |
| W2 | Standard optional developer buy/lock, exact rent hold, native release/restart and manual-release publication; reviewed frozen3native cases. | Final combined-current-source qualification and actual owner escrow/release; paired-denominated second approval remains separate. |
| W3 | Selected migration capture, native-owned approval/open/deliver/close and app read composition, exact unused-signer markers and bounded freshness discovery. | Genuine migration/cohort/owner and full server/live journeys; synthetic authorization is not an owner approval. |
| W4 | Promotion signature/conservation checks, fixed read-only provider, owned outbox/private quote repositories, optional narrow grant, policy/unsigned constructor and platform original recovery. Isolated paid-launch composer is in review. | Fresh-process recovery from stored consent, zero-SOL service-fee compatibility, creator/burn/vault/publication qualification, distinct downstream source/billing composition, genuine provider delivery and platform accepted-send recovery. |
| W5 | Retained Daily obligations and bounded grouped bitmap-original recovery. |1000recipient completion, authentic cohort/conservation and endurance. Earlier1000attempt timed out; it is not qualified. |
| W6 | Bounded readonly pages pinned to endpoint/head and historical purchase MC left unknown without contemporary supply. | Full historical/native joins and genuine trading/QuickBuy/purchase journeys; readonly pages confer no admission. |
| W7 | Durable admin signing fence, legacy uncertain quarantine, cap holds and OTP negatives. | Actual SIWS/X/admin sessions, fixed-recipient credit, real caps and complete fee coverage. |
| W8 | Logical33relation+FILE restore witness, immutable original preservation and copied-policy refusal; isolated2native cases. | Physical/PITR/ACL/sequence and atomic PG+FILE cutover, real role rotation, host restore/endurance and liability clearance. |

Maintained inventories list 424 security files / 2,716 required titles and 40 native files / 167 required titles. Those totals are an inventory, not a full-current-suite pass claim. Current work remains Devnet-first; Mainnet activation is parked.

## Latest verification and remaining blockers

At `b2ee0de0`, the maintained unit layer passed 429 cases (424 required), and all four required source cases passed. The ATA-recreation qualification passed six cases, including both required creator/referral cases, with all five resources cleaned up. It covers SPL and Token-2022, lost replies and fresh-owner recovery using actual isolated PostgreSQL/HTTP with a synthetic bank. The prefunded-ATA CPI checks passed separately in portable tests; no live validator execution is claimed.

The merged discovery/browser packet passed 51 focused integration cases, eight Chromium cases at 320/390/900/1280px and a Devnet production build on a byte-verified source overlay. The later root atomic integration passed 60 focused cases. A separate actual installed-SDK fee regression fixes all 13 selected callers; a keyless Devnet probe confirmed the finalized fee API. Read-only Devnet Global data matched the SDK's eight buyback recipients. Public evidence is in `docs/evidence/`; these probes did not sign, simulate or submit transactions.

The maintained integration layer at `a90b8d8b` passed all 2,311 actual cases and all 2,237 required titles with no failures or skips. The complete maintained browser layer at `ae082359` then passed all 39 actual and required cases, also without failures or skips. The earlier 2,272-case run with a corrupted required title remains preserved as a failed report. Later additions have separate focused verification: the post-lock SQL consent guard passed four portable cases and one real PostgreSQL lock case; the unsigned paired constructor passed eight cases. Final combined composer and candidate qualification remain separate.

The first isolated paid-launch lifecycle case failed before consent or transport because its synthetic Global fixture did not contain the installed SDK's fixed buyback recipients. The guard remains strict. Test fixture correction and consent/restart fixes are reviewed separately. The post-lock SQL expiry guard is now integrated and its real PostgreSQL lock test passed. A later positive-fee lifecycle attempt reached saved setup, then failed native vault quoting; its hidden inner cause is being diagnosed. Valid zero-SOL fee support and fresh-process recovery are also pending. No paid-launch lifecycle success is claimed yet.

W9 remains stopped. No newer candidate image, host role/key approval, public metadata routing, genuine cohort, provider delivery or live financial acceptance has been qualified. Mainnet remains parked until genuine Devnet acceptance.

## Assigned remaining workstreams

The user has requested continued implementation. These lanes are now assigned; coordinate before taking any of their files. The initial implementation wave used isolated18fb worktrees; current follow-ups must use the coordinator's latest checked baseline and return patches for reviewed sequential integration. W9 remains stopped.

| Lane | Active owner |
| --- | --- |
| C5 | Coordinator: persistent public metadata tools and host readiness |
| W1 | Coordinator agents `paired_fresh_intake`, `paired_intake_review`, and `w3_community_implementation`: reviewed paired claims; next launch foundations are scoped separately |
| W2 | Coordinator subagent `w2_developer_implementation`: Standard developer buy/escrow/release |
| W3 | Coordinator: integrated community runtime; genuine migration and owner acceptance remain open |
| W4 | Chat `01a278f1-81dc-7e71-a92d-3c79b44c3613`, newly assigned non-W9 work: agency promotion/native proofs and trusted provider composition |
| W5 | That chat's `w5_rewards` subagent: retained Daily work and holder scale |
| W6 | That chat's `w6_history` subagent: historical receipt pages and contemporaneous purchase-call valuation |
| W7 | That chat's `w7_identity` subagent: admin original/cap/OTP gaps, with wallet/X ownership coordinated |
| W8 | Reserved to that chat's next available slot: isolated restore/rotation/endurance |

These are implementation assignments, not completed fixes or live acceptance. The chat previously delivering W9 has been explicitly reassigned W4–W8; it is not continuing W9.

### W1 — Paired launch and paired claim completion

- Audit the existing paired creation, registration and creator/referral/X claim implementations against the current selected-generation runtime.
- Complete missing private typed intake, actual source admission, family execution permissions, wallet-before-custody signatures, native funding/payment proofs, public route and browser composition.
- Preserve each paired asset's exact mint, token program, decimals, ATA/rent rules, frozen beneficiary and whole-claim net.
- Test partial success, owner changes, rejected approval, duplicate obligations, accepted-send timeout and restart without replacement.
- Paired **trading-fee referral claims** have a separate implementation already owned by C1/C4; do not redo those.

Historical discovery context (creator/referral backend is now integrated; verify current source before editing): `src/app/controllers/launch-submit.js` rejects selected `quoteMint`; `server/routes/pair-launch.mjs` disables that selected entry. `server/routes/v3-routes.mjs` does not install creator/X paired claim services, and `server/paired-claim-service.mjs` reports unavailable capabilities. The selected source now has narrowly reviewed creator/referral funding and community families; flags alone do not add unsupported X or paired-launch signing/transport. X receipt checks retain original IDs, while fresh X funding/payment remains open. Proposed isolated ownership: paired service/transport modules, paired wallet preparation, pair-launch/paired-token-claims routes and a new paired browser/private bridge. Coordinate startup, source/journal and launch-submit changes with C5. Start tests with native `custody-paired-wallet-preparation`, `paired-claim-postgres`, `devnet-generation-sources` and security `paired-claim-service`, `paired-claim-native-proof`, `paired-x-phases`.

### W2 — Developer buy, escrow and unlock/release

- Identify missing selected custody composition for optional developer buy/lock and eventual unlock/release.
- Prove original beneficiary, exact locked amount and configured elapsed period; reject early, duplicate and redirected releases.
- Preserve accepted originals across expiry/restart. New Standard currently supports its narrow no-developer-buy form: do not silently broaden it.
- Historical pending records require native and owner proof; a worker summary marked `ready` is not itself a payable release.

Historical problem (fixed in integrated52757904; do not duplicate): `submitCustodyStandardLaunch` and `buildCustodyStandardTransaction` previously rejected nonzero developer buy. `server/custody-launch-creator-policy.mjs` excludes `developerLockSeconds` and reconstructs reserve-only inventory; setup eligibility rejects developer prerequisites and Standard publication lacks the finalized lock. Reuse `verifyLaunchDeveloperLock` in `server/developer-token-lock.mjs`. The native release quote/terminal adapter already exists in `server/custody-native-developer-adapter.mjs`; selected preparation/source/journal composition remains missing. The legacy auto-release worker is excluded in API-only mode; the wallet release UI does not prove private keeper coverage. Proposed ownership spans the Standard builder, creator policy, eligibility/publication and narrow release producer/source/projection, so coordinate these C5-owned files before editing. Cover original beneficiary, distinct purchased/community amounts, signed lock duration, finalized unlock clock, retries and ambiguous sends. Start with native creator-policy/setup-eligibility/launch-wallet tests and portable `custody-native-developer-adapter`, `developer-release-originals`, `devnet-generation-developer`. Paired-denominated developer buy is a separate second-approval flow.

### W3 — Community migration, delivery and claims

- Complete selected-generation migration/archive/root, private setup/delivery/funding/claim routes and browser composition where missing.
- Require genuine migration/eligibility inputs and the actual owner approval.
- Prove every vault/recipient delta, account rent and fee; test ineligible, duplicate, expired and interrupted delivery/claim cases.
- Preserve archived sources and pending originals. Do not reinterpret quarantined old coins as fresh sources.

### W4 — Agency own-coin buyback and promotion delivery

- Qualify own-coin curve and AMM buy/burn against independent PRICE and authority roles, exact budgets, acquired-token/supply changes and retained originals.
- Complete fixed provider-delivery verification for promotion/publication, separate from its native billing proof; prove idempotent delivery and recovery.
- Provider acknowledgements, outbox JSON and injected mocks are not genuine delivery acceptance. Do not publish posts or charge a provider without explicit authorization for that action.
- Platform $RICH buyback remains a separate flow and needs its own genuine accepted-send recovery proof.

### W5 — Holder rewards, Daily Bonus and 1,000-recipient scale

- Audit actual funded eligibility snapshots, schedules, pool assignments, ordinary holder net credits and reserve conservation against the current custody integrations.
- Verify current-policy UTC Daily Bonus cutoff, complete ranking/history coverage, paid credits, retained unfunded obligations and restart reconciliation.
- Prepare a bounded 1,000-recipient plan: authentic cohort/history, funding, ATA/rent/fees, every credit, recovery and sustained-worker evidence.
- Synthetic wallets are useful tests and cannot substitute for the genuine cohort acceptance requirement. Report missing authentic data precisely.

### W6 — Native history, purchase calls and financial reconciliation

- Finish bounded native adapters/joins among originals, manifests, funding, category withdrawals, pools, schedules and accounts.
- Resolve the historical inventory beyond one 128-row/30-second verification window through reviewed pagination/adapters; do not raise caps or count a partial scan as complete.
- Obtain genuine historical reserve ratios for purchase-call entry market cap and P&L; never replace unknown values with zero or current prices.
- Verify buy/sell/Quick Buy, listing/boost burns and purchase calls from actual token/SOL/fee/history receipts, including accepted-send recovery.
- Exercise sealed first-touch referral attribution through an actual quote, same-transaction fee and each level's payment, including duplicate rejection. Verify remote mobile-relay Quick Buy separately.
- Purchase calls need actual owner, wrong-owner, negative, accepted-send and restart cases.

### W7 — Wallet, X and admin acceptance preparation

- Build/check genuine Phantom/SIWS reconnect, refresh, expiry, session-cookie and wrong-owner journeys against one frozen candidate.
- Reconcile the existing pending Bk X claim with its real X owner, bound wallet, setup/funding/payment originals and whole-claim net.
- Verify a new connected-wallet X claim with real unbound entitlement and X/wallet ownership; test wrong identity and duplicates.
- Complete admin negatives/recovery: real OTP expiry/replay, tampering, fixed recipient, applicable caps, second-admin/delay and original-preserving recovery.
- Use a fresh allowlisted-email OTP and prove exact withdrawal debit, fixed-recipient credit and fees. For both X cases, prove finalized receiving-wallet credit and whole-claim fees/net.
- Existing project credentials/public wallet references may be inspected appropriately; creating a QA identity does not establish another person's X or admin ownership.
- Coordinate with C5 before any live test. The public deployment is still the old read-only preview until the coordinator changes it.

### W8 — Recovery, restore, rotation and endurance

- Independently audit the retained old financial store and quarantine, with exact original IDs, native status and conservative liability bounds.
- Rehearse financial restore with pending originals, credential/authority rotation, host recovery and sustained worker operation on isolated copies.
- Verify all financial families and physical writers are either qualified or explicitly refused. The last checked census still had **142 unsupported/unverified sites**; passing the census does not close them.
- Never wipe old ledgers, discard uncertain originals or treat a fresh empty database as liability clearance.
- C5 owns the active host and deployment packet; propose isolated rehearsals and patches first.

### W9 — Deterministic final integration and performance verification

**Complete and stopped by the user. No further W9 work, packaging, audits or repeated tests.**

- Completed: raw-module dependency resolution and bounded Vite setup, actual deadline recovery and accepted recovery-receipt loss tests. The earlier dropped-execute-response scenario remains explicitly unqualified.
- Completed: independent raw-Git, corrected stopped-image, compiled-origin and pinned-base audit for the candidate below; keyless composed startup evidence is separate from live acceptance.
- Further work requires a new focused assignment from C5. Do not repeat completed suites, read private role keys or send transactions independently.

## Coordinator's remaining release sequence

Completed for the current candidate: C1–C4 integration, authoritative Standard claim markers, maintained inventories, the recorded financial regression checkpoint and affected C5 checks, production image build and independent stopped-image provenance. The isolated canary packet is rendered locally and remains inactive.

1. Establish persistent exact per-mint public metadata/image hosting at `funded.vip` before intake grants its ticker lease. The current public preview uses a separate store. Candidate-private GET responses cannot satisfy this gate. Preserve metadata after any successful or uncertain launch; identify the actual Devnet tunnel ingress before proposing a change.
2. Validate actual root-owned read-only signer mounts and their identities, isolated database/four SQL roles, private services, configuration pins and source/generation/release identity. Provisioning and real signer copies have not occurred. Existing host files are not all root-owned; do not silently repurpose them.
3. Complete conservative native liability reconciliation and the concrete canary budget/owner approval. The refreshed legacy census is not liability clearance; public balances are not verified spendable funds.
4. Rehearse rollback and financial restore with retained originals, then execute only the reviewed Devnet canary sequence. Record real wallet/chain receipts and accepted-send/restart evidence. The restricted profile disables eight financial switches; it does not supply an automatic creator/mint/window or aggregate-spend allowlist.
5. Integrate assigned W1–W8 engineering work in isolated branches, with affected-source review and tests. Rebuild/requalify the candidate whenever included runtime changes require it.
6. Keep every unverified owner/data/provider/scale case open until its actual evidence exists. A successful Standard launch alone cannot close all Devnet flows.

## Genuine Devnet journeys still awaiting acceptance

These are live acceptance requirements, separate from the engineering regressions above. Coordinate with C5 before exercising them.

- Standard: reviewed release-pinned agency/service terms, exact creator+mint launch and custody vault originals, router/reserve setup, registration and source publication; lost acknowledgement, reload and restart recovery.
- Trading: genuine first-touch referral binding through buy/sell/Quick Buy, exact same-transaction trading fee, each recipient level's payment and duplicate refusal; remote mobile relay separately.
- Earnings: collection through cumulative settlement, mint automation, community/holder funding and every payout category, with exact gross/net/fee and no double counting across history.
- Platform $RICH buyback: both curve and AMM routes with independent PRICE, fee/slippage caps, native vault/token/supply changes and retained-original recovery. Agency own-coin buyback is a different journey.
- Complete W1–W8's owner, holder, Daily Bonus, X, admin, delivery, migration, unlock, history, scale, restore and endurance cases using their authentic inputs.

The candidate build/image and locally rendered policy/generation are now recorded. Actual host credential/configuration pins, owner approval references and live acceptance receipts remain open. Earlier role policy and deployment approval are stale; requalify the actual funded roles and exact family permissions before a canary. Keyless startup and synthetic fixtures cannot supply those approvals. Use each case's proof, stop and rollback requirements in `config/devnet-live-acceptance-2026-12-15.json` and `docs/devnet-mainnet-flow-matrix-2026-12-14.md`.

## Mainnet — parked until Devnet is cleared

Gated backend preparation/handoff/recovery/registration, isolated PostgreSQL startup/drain and several recovery fixes exist locally. They are not live acceptance. Remaining work includes actual browser launch entry/wallet continuity, real signing/transport issuance, exact deployed ProgramData/release/custody admission, and unsupported optional promotion/developer/paired/X paths.

All **14 selected-program live cases** remain unaccepted:

1. Admin/operations withdrawal.
2. Standard launch.
3. Promotion launch and burn cancellation recovery.
4. Buy and sell.
5. Collect and settle.
6. Creator payout.
7. Holder rewards.
8. Daily Bonus.
9. X payout.
10. Protocol/operations/referral/community/agency payouts.
11. Curve and AMM buyback/burn.
12. Community migration claim.
13. Developer unlock.
14. Accepted-send timeout, duplicate and restart recovery.

Additional Mainnet items: listing burns, boosts, nonprogram trading, Quick Buy including remote mobile relay, purchase calls, automatic trade-referral commissions, genuine historical reserve data, initialization/LUT/retry/canary funding, guardian drills, backup/rotation/endurance and actual cold-owner/release approval. Reconcile the eight earlier integration gaps against current local code: durable metadata/symbol/quote, authenticated HTTP admission, isolated startup/drain, wallet and cold custody, original-specific transport, finalized registration and recovery. Revalidate the deployment payer reference, program revision/ID/ProgramData and final spend amount; qualify/fund selected roles and guardian, including the funding transfers themselves. Case-specific proof/stop/rollback requirements remain in `config/mainnet-acceptance-plan.json`. The **15 SOL ceiling includes the protected 3 SOL reserve**; priority cap remains zero unless properly reviewed. The historical 5.969142050 SOL proposal is partial, not a final approved budget. Do not activate, deploy or spend Mainnet funds while Devnet remains open.

Optional obsolete-worktree/archive housekeeping is separate from financial acceptance. Historical CI, a prior admin withdrawal and 17 prior Daily payouts do not count as new-candidate acceptance.

## Evidence and current limits

- Historical local security checkpoint: 2,492 passes across four layers; superseded by the 2,530-pass checkpoint and affected C5 checks below.
- Latest checkpoint: 396 unit, 2,099 integration, 31 browser and four source passes: 2,530 local security passes. Production integration: 181 passes, all 177 required satisfied, one existing Windows-only skip. Combined native: 143 registered passes, all 137 required cases, no skips/failures and cleanup confirmed, from frozen archive `f4a2338551136db7b4aa01502b6cf24f450cc816ac170cf5462bfdb7ee07add8`. The subsequent two-file browser configuration repair passed the full browser layer; all other 2,247 captured files, including every runtime/native case, were unchanged. These numbers are engineering evidence, not live acceptance. Exact report hashes and limits are in `docs/evidence/devnet-functional-checkpoint-2026-12-15.json`.
- W9's delivered hashes, exact native/browser results and qualified recovery-receipt fault boundary are retained in `docs/evidence/devnet-w9-integration-2026-12-15.json`. The earlier dropped-execute-response scenario is explicitly unqualified.
- Real PostgreSQL source/restart check: 39 unique cases passed and retained quote/receipt/source digest matched after restart.
- Real Devnet read-only Standard simulation passed: 1,199 bytes, two zero signatures, 274,935 compute units and 36,147,368 lamports simulated creator debit. **Nothing was signed or sent.**
- Candidate image `sha256:a10185efd6b8aaa0a060a558fe69a5b1eff0bbd7f5c223422ae3781a04d73a8c` passed actual stopped-image and independent W9 audits: 1,900 raw Git runtime files; source SHA `e534ad1091f9d9d828c50ceea01985120616cc1cccb84a34d22d7433a654211a`; browser SHA `14643aadb1238da9e42360e20d2e74f158eefc7b261c4ecff7b9e79472e81a8d`; exactly one compiled `https://funded.vip` marker. The initial image was rejected for archive CRLF conversion and unfiltered tar context; the corrected producer verifies raw bytes and uses Docker's directory context. Strict verifier checks were preserved.
- Public C5 image, canary-render, checker, read-only liability and ingress evidence, with exact local report hashes and remaining gates: `docs/evidence/devnet-c5-qualified-image-2026-12-15.json`. Its status labels describe the captured evidence and do not implement runtime kill switches or operator budget allowlists.
- Current C5 affected checks: 31 browser cases, four source cases, eight origin checks, three canary-profile checks and five actual keyless component bootstraps passed. Local mount rehearsal passed four components with non-key placeholders and no network; actual host signer mounts remain unqualified. These results do not rerun or supersede every earlier financial regression.
- Read-only host refresh at 2026-12-15 10:47 UTC confirmed the same 62 launch keys and unchanged reward-file SHA `2fe31f01731dfa22c68967c2f105eb1e3a368b6dd4289ed668063952e7c2cd6c`. Selected custody journal tables were absent, not proven empty. Queued buybacks and awaiting-signature creator funding remain in the legacy inventory. No liability clearance was issued.
- No live signing or fund movement has occurred in this implementation pass. The live Devnet preview is still build `e30643dd`; Mainnet was not activated.
- Reference files: `docs/superpowers/plans/2026-12-15-devnet-functional-completion.md`, `config/devnet-live-acceptance-2026-12-15.json`, `docs/devnet-live-acceptance-2026-12-15.md`, `docs/evidence/devnet-recovery-inventory-2026-12-15.json`, `docs/evidence/devnet-standard-native-simulation-2026-12-15.json`, `config/mainnet-acceptance-plan.json`.

## Paired launch construction boundary

The integrated unsigned diagnostic constructor preserves one exact buy cap instead of adding the SDK slippage a second time. It checks native-format captured asset/fee/agency data, protected routing, two unsigned owners and the 1,232-byte limit. Eight focused tests passed after a review fixed acceptance of the actual 1,088-byte Global layout. A static lookup-table fixture measured 1,332/1,331 bytes for SPL/Token-2022; three extra wallet addresses still measured 1,239/1,238. Four synthetic launch-specific entries produced 1,208/1,207. This is construction evidence only: actual owned private pricing/quote policy, operator lookup-table provisioning, creator consent, source admission, signing and transport remain unimplemented. The module creates no permission for those steps.
