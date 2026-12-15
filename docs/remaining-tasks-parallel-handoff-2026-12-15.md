# Remaining work and parallel-chat handoff

Snapshot: 15 December 2026. Refresh ownership with the coordinator before editing: this is an active, changing checkout.

Coordinator chat: **Fix Devnet and Mainnet flows**.

- Thread ID: `01a2784f-e70d-74a2-a2af-b9d00e88fe73`
- Codex host: `local`
- Project: `C:\Data\funded.app`
- Baseline commit: `36eecb2d0e5ee009d41b1ace2769325591f0f95d`
- Coordinator working branch: `codex/devnet-functional-recovery-20261215`
- Verified code checkpoint: `4569b6ec35e84def967f2b99b4bb55e48c189852`. Later documentation-only updates may follow it; obtain the current checked SHA from C5 before starting.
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
| C5 | Coordinator | Preserve integrated source; build/verify the production image, actual stopped-image bytes and browser provenance; qualify isolated host mounts and actual family policy/roles; finish Devnet release/canary, remaining integration and acceptance evidence. Inventories, writer fingerprints and raw Git source manifest now pass. |
| C6 / W9 | External chat `01a278f1-81dc-7e71-a92d-3c79b44c3613` | Reviewed five-file recovery/diagnostic patch and subsequent two-file bounded Vite configuration repair are integrated. Final coordinator checks passed 2,530 local security and 143 native cases. W9 also proved the separate CPU-throttled deadline case. Do not duplicate these edits; actual image/live acceptance remains open. |

Frequently edited shared files are reserved to this session: `server/custody-*.mjs`, `server/devnet-generation-*.mjs`, `server/postgres/*.mjs`, `db/devnet-isolation.sql`, `server/app-custody-runtime.mjs`, `server/custody-resident-service.mjs`, selected custody routes, `src/features/shared/wallet-claim.js`, Claim All controllers, launch recovery helpers, and maintained test/census inventories. Propose changes to these as isolated patches after ownership agreement.

## Workstreams other chats can take

### W1 — Paired launch and paired claim completion

- Audit the existing paired creation, registration and creator/referral/X claim implementations against the current selected-generation runtime.
- Complete missing private typed intake, actual source admission, family execution permissions, wallet-before-custody signatures, native funding/payment proofs, public route and browser composition.
- Preserve each paired asset's exact mint, token program, decimals, ATA/rent rules, frozen beneficiary and whole-claim net.
- Test partial success, owner changes, rejected approval, duplicate obligations, accepted-send timeout and restart without replacement.
- Paired **trading-fee referral claims** have a separate implementation already owned by C1/C4; do not redo those.

Concrete starting points: `src/app/controllers/launch-submit.js` rejects selected `quoteMint`; `server/routes/pair-launch.mjs` disables that selected entry. `server/routes/v3-routes.mjs` does not install creator/X paired claim services, and `server/paired-claim-service.mjs` reports unavailable capabilities. `snapshotCustodySourceRequest` admits only the reviewed reward phases; a flag change cannot add paired signing/transport. Existing `custody-paired-wallet-preparation.mjs` covers creator funding only, and the X browser `{}` request lacks the stored intent ID required by its route. Proposed isolated ownership: paired service/transport modules, paired wallet preparation, pair-launch/paired-token-claims routes and a new paired browser/private bridge. Coordinate startup, source/journal and launch-submit changes with C5. Start tests with native `custody-paired-wallet-preparation`, `paired-claim-postgres`, `devnet-generation-sources` and security `paired-claim-service`, `paired-claim-native-proof`, `paired-x-phases`.

### W2 — Developer buy, escrow and unlock/release

- Identify missing selected custody composition for optional developer buy/lock and eventual unlock/release.
- Prove original beneficiary, exact locked amount and configured elapsed period; reject early, duplicate and redirected releases.
- Preserve accepted originals across expiry/restart. New Standard currently supports its narrow no-developer-buy form: do not silently broaden it.
- Historical pending records require native and owner proof; a worker summary marked `ready` is not itself a payable release.

Concrete starting points: `submitCustodyStandardLaunch` and `buildCustodyStandardTransaction` reject nonzero developer buy. `server/custody-launch-creator-policy.mjs` excludes `developerLockSeconds` and reconstructs reserve-only inventory; setup eligibility rejects developer prerequisites and Standard publication lacks the finalized lock. Reuse `verifyLaunchDeveloperLock` in `server/developer-token-lock.mjs`. The native release quote/terminal adapter already exists in `server/custody-native-developer-adapter.mjs`; selected preparation/source/journal composition remains missing. The legacy auto-release worker is excluded in API-only mode; the wallet release UI does not prove private keeper coverage. Proposed ownership spans the Standard builder, creator policy, eligibility/publication and narrow release producer/source/projection, so coordinate these C5-owned files before editing. Cover original beneficiary, distinct purchased/community amounts, signed lock duration, finalized unlock clock, retries and ambiguous sends. Start with native creator-policy/setup-eligibility/launch-wallet tests and portable `custody-native-developer-adapter`, `developer-release-originals`, `devnet-generation-developer`. Paired-denominated developer buy is a separate second-approval flow.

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

**Assigned to the external W9 chat above. Choose W1–W8 for additional chats unless the coordinator reassigns work.**

- Capture and explain the intermittently failing native browser-to-vault HTTP handoff under concurrent QA. Focused runs pass, but repeated combined runs have failed; one focused run took about 31 seconds.
- Identify the exact failing stage/deadline and actual request/recovery behavior. Do not merely increase timeouts, retry until green or remove required cases.
- Repair the existing raw-module browser fixture that cannot resolve `wallet-claim.js`'s `bs58` import, then rerun the affected X-claim recovery case.
- Independently check source/image provenance and actual composed startup without reading private role keys or sending transactions.
- This is a useful immediate read-only lane while C1–C4 finish. Coordinate any production fixes with their owners.

## Coordinator's remaining release sequence

1. Integrate C1–C4 and accepted review fixes, including truthful pending/partial states.
2. Verify the implemented authoritative Standard claim markers and relevant public/browser composition against the frozen candidate.
3. Refresh the maintained security/native inventories and exact writer/context fingerprints. Do not relabel unsupported writers as accepted.
4. Run the final focused/broad checks against one frozen source; resolve the known intermittent native handoff and browser-fixture failure.
5. Build a production Devnet image from the checked source revision, with developer wallets disabled and metadata origin `https://funded.vip`.
6. Verify raw Git runtime files against actual stopped-image bytes, browser production identity/source digest, and exact image digest.
7. Render the isolated host packet; validate actual root-owned read-only role mounts, four SQL roles, private services, current flags, source/generation/release identity and conservative liabilities. Existing host files are not all root-owned; do not silently repurpose them.
8. Rehearse rollback/restore, then execute only the reviewed Devnet activation/canary sequence. Record real wallet/chain receipts and accepted-send/restart evidence.
9. Keep each unverified owner/data/provider/scale case open until its actual evidence exists. Do not declare all Devnet flows accepted from a successful Standard launch alone.

## Genuine Devnet journeys still awaiting acceptance

These are live acceptance requirements, separate from the engineering regressions above. Coordinate with C5 before exercising them.

- Standard: reviewed release-pinned agency/service terms, exact creator+mint launch and custody vault originals, router/reserve setup, registration and source publication; lost acknowledgement, reload and restart recovery.
- Trading: genuine first-touch referral binding through buy/sell/Quick Buy, exact same-transaction trading fee, each recipient level's payment and duplicate refusal; remote mobile relay separately.
- Earnings: collection through cumulative settlement, mint automation, community/holder funding and every payout category, with exact gross/net/fee and no double counting across history.
- Platform $RICH buyback: both curve and AMM routes with independent PRICE, fee/slippage caps, native vault/token/supply changes and retained-original recovery. Agency own-coin buyback is a different journey.
- Complete W1–W8's owner, holder, Daily Bonus, X, admin, delivery, migration, unlock, history, scale, restore and endurance cases using their authentic inputs.

The Devnet live-acceptance packet still needs actual build/image, runtime generation/release/policy, credential pins, approval references and acceptance receipts. Earlier role policy and deployment approval are stale; requalify the actual funded roles and exact family permissions before a canary. Keyless startup and synthetic fixtures cannot supply those approvals. Use each case's proof, stop and rollback requirements in `config/devnet-live-acceptance-2026-12-15.json` and `docs/devnet-mainnet-flow-matrix-2026-12-14.md`.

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

- Full earlier local security checkpoint: 2,492 passes across the four layers; later source changes still need final affected-file checks.
- Latest checkpoint: 396 unit, 2,099 integration, 31 browser and four source passes: 2,530 local security passes. Production integration: 181 passes, all 177 required satisfied, one existing Windows-only skip. Combined native: 143 registered passes, all 137 required cases, no skips/failures and cleanup confirmed, from frozen archive `f4a2338551136db7b4aa01502b6cf24f450cc816ac170cf5462bfdb7ee07add8`. The subsequent two-file browser configuration repair passed the full browser layer; all other 2,247 captured files, including every runtime/native case, were unchanged. These numbers are engineering evidence, not live acceptance. Exact report hashes and limits are in `docs/evidence/devnet-functional-checkpoint-2026-12-15.json`.
- W9's delivered hashes, exact native/browser results and qualified recovery-receipt fault boundary are retained in `docs/evidence/devnet-w9-integration-2026-12-15.json`. The earlier dropped-execute-response scenario is explicitly unqualified.
- Real PostgreSQL source/restart check: 39 unique cases passed and retained quote/receipt/source digest matched after restart.
- Real Devnet read-only Standard simulation passed: 1,199 bytes, two zero signatures, 274,935 compute units and 36,147,368 lamports simulated creator debit. **Nothing was signed or sent.**
- Devnet host candidate, source/image verifier and isolated keyless bootstraps exist. The final reviewed image and live mounts/activation are not complete.
- No live signing or fund movement has occurred in this implementation pass. The live Devnet preview is still build `e30643dd`; Mainnet was not activated.
- Reference files: `docs/superpowers/plans/2026-12-15-devnet-functional-completion.md`, `config/devnet-live-acceptance-2026-12-15.json`, `docs/devnet-live-acceptance-2026-12-15.md`, `docs/evidence/devnet-recovery-inventory-2026-12-15.json`, `docs/evidence/devnet-standard-native-simulation-2026-12-15.json`, `config/mainnet-acceptance-plan.json`.
