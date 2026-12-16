# Remaining work and parallel-chat handoff

Snapshot: 15 December 2026. Refresh ownership with the coordinator before editing: this is an active, changing checkout.

Coordinator chat: **Fix Devnet and Mainnet flows**.

- Thread ID: `01a2784f-e70d-74a2-a2af-b9d00e88fe73`
- Codex host: `local`
- Project: `C:\Data\funded.app`
- Baseline commit: `36eecb2d0e5ee009d41b1ace2769325591f0f95d`
- Required order: finish and genuinely verify Devnet first; Mainnet follows.

## Paste this into each new chat

```text
Work on C:\Data\funded.app. Read docs/remaining-tasks-parallel-handoff-2026-12-15.md first.
Take workstream W__ only. Coordinate with the existing chat “Fix Devnet and Mainnet flows”, thread 01a2784f-e70d-74a2-a2af-b9d00e88fe73, host local.
I authorize coordination/status messages to that coordinator chat. Send your proposed task and exact file ownership before editing; wait for its acknowledgement if those files are already owned.
Use an isolated codex/ branch/worktree. Current implementation is uncommitted: do not start from the old HEAD alone. Ask the coordinator for its current source overlay/snapshot before implementing against shared interfaces.
Preserve all existing work. Do not reset, clean, delete worktrees, change credentials, deploy, activate Mainnet or move live funds. Do not weaken existing custody, source, signature, budget or native-proof guards.
Read the repository AGENTS.md and applicable skills. CodeGraph and CCE were unavailable in the coordinator environment; use targeted searches if unavailable here too.
Implement the assigned missing integration, meaningful positive/negative/recovery tests, and exact ownership/proof checks. Use real available project configuration; never invent approvals, owner identity, provider delivery, funded cohorts or acceptance receipts.
Return changed files, exact tests/results, source base/patch or commit, remaining blockers, and integration instructions. Keep synthetic engineering tests distinct from actual on-chain/live acceptance.
```

## Current session owns these — do not duplicate

| ID | Current owner | Remaining closeout |
| --- | --- | --- |
| C1 | `devnet_launch` | Finish native rechecks for paired referral ATA rent/state changes, Token-2022 ImmutableOwner support, and cancelled/expired metadata ticker retirement. Code is implemented; final integration results remain to collect. |
| C2 | `funding_history` | Finish integration verification of expired **unsigned, never-reserved** preparation successors across vault, collection, settlement, automation, funding and direct payouts. Old originals stay retained; signed/reserved/uncertain work cannot be replaced. Core fixes and targeted tests passed; final combined run remains. |
| C3 | `rewards_ui_parallel` | Rewards Claim All uses one request per private Standard collection; bounded polling recovers pending trade claims; browser vault handoff validates and stores exact successors. Focused tests/build passed. Coordinator must install the authoritative per-row `claimMode` marker and complete integration verification. |
| C4 | `trade_reconciliation_parallel` | Move bounded trade-receipt backfill to the actual private custody owner, protect scan checkpoints/completion from app-role writes, recover missed browser receipt hints, release abandoned quote capacity only after complete finalized scans, and reconcile pending SOL/SPL claims through no-send original recovery on authenticated GET. **Active implementation.** |
| C5 | Coordinator | Claim-mode marker, remaining integration regressions, test inventories, writer census, final source/image provenance, candidate image, isolated runtime/mount qualification, Devnet release/canary and evidence. |

Frequently edited shared files are reserved to this session: `server/custody-*.mjs`, `server/devnet-generation-*.mjs`, `server/postgres/*.mjs`, `db/devnet-isolation.sql`, `server/app-custody-runtime.mjs`, `server/custody-resident-service.mjs`, selected custody routes, `src/features/shared/wallet-claim.js`, Claim All controllers, launch recovery helpers, and maintained test/census inventories. Propose changes to these as isolated patches after ownership agreement.

## Workstreams other chats can take

### W1 — Paired launch and paired claim completion

- Audit the existing paired creation, registration and creator/referral/X claim implementations against the current selected-generation runtime.
- Complete missing private typed intake, actual source admission, family execution permissions, wallet-before-custody signatures, native funding/payment proofs, public route and browser composition.
- Preserve each paired asset's exact mint, token program, decimals, ATA/rent rules, frozen beneficiary and whole-claim net.
- Test partial success, owner changes, rejected approval, duplicate obligations, accepted-send timeout and restart without replacement.
- Paired **trading-fee referral claims** have a separate implementation already owned by C1/C4; do not redo those.

### W2 — Developer buy, escrow and unlock/release

- Identify missing selected custody composition for optional developer buy/lock and eventual unlock/release.
- Prove original beneficiary, exact locked amount and configured elapsed period; reject early, duplicate and redirected releases.
- Preserve accepted originals across expiry/restart. New Standard currently supports its narrow no-developer-buy form: do not silently broaden it.
- Historical pending records require native and owner proof; a worker summary marked `ready` is not itself a payable release.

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

### W7 — Wallet, X and admin acceptance preparation

- Build/check genuine Phantom/SIWS reconnect, refresh, expiry, session-cookie and wrong-owner journeys against one frozen candidate.
- Reconcile the existing pending Bk X claim with its real X owner, bound wallet, setup/funding/payment originals and whole-claim net.
- Verify a new connected-wallet X claim with real unbound entitlement and X/wallet ownership; test wrong identity and duplicates.
- Complete admin negatives/recovery: real OTP expiry/replay, tampering, fixed recipient, applicable caps, second-admin/delay and original-preserving recovery.
- Existing project credentials/public wallet references may be inspected appropriately; creating a QA identity does not establish another person's X or admin ownership.
- Coordinate with C5 before any live test. The public deployment is still the old read-only preview until the coordinator changes it.

### W8 — Recovery, restore, rotation and endurance

- Independently audit the retained old financial store and quarantine, with exact original IDs, native status and conservative liability bounds.
- Rehearse financial restore with pending originals, credential/authority rotation, host recovery and sustained worker operation on isolated copies.
- Verify all financial families and physical writers are either qualified or explicitly refused. The last checked census still had **142 unsupported/unverified sites**; passing the census does not close them.
- Never wipe old ledgers, discard uncertain originals or treat a fresh empty database as liability clearance.
- C5 owns the active host and deployment packet; propose isolated rehearsals and patches first.

### W9 — Deterministic final integration and performance verification

- Capture and explain the intermittently failing native browser-to-vault HTTP handoff under concurrent QA. Focused runs pass, but repeated combined runs have failed; one focused run took about 31 seconds.
- Identify the exact failing stage/deadline and actual request/recovery behavior. Do not merely increase timeouts, retry until green or remove required cases.
- Repair the existing raw-module browser fixture that cannot resolve `wallet-claim.js`'s `bs58` import, then rerun the affected X-claim recovery case.
- Independently check source/image provenance and actual composed startup without reading private role keys or sending transactions.
- This is a useful immediate read-only lane while C1–C4 finish. Coordinate any production fixes with their owners.

## Coordinator's remaining release sequence

1. Integrate C1–C4 and accepted review fixes, including truthful pending/partial states.
2. Finish missing authoritative Standard claim markers and all relevant public/browser composition.
3. Refresh the maintained security/native inventories and exact writer/context fingerprints. Do not relabel unsupported writers as accepted.
4. Run the final focused/broad checks against one frozen source; resolve the known intermittent native handoff and browser-fixture failure.
5. Preserve the work on a real source revision and build a production Devnet image with developer wallets disabled and metadata origin `https://funded.vip`.
6. Verify raw Git runtime files against actual stopped-image bytes, browser production identity/source digest, and exact image digest.
7. Render the isolated host packet; validate actual root-owned read-only role mounts, four SQL roles, private services, current flags, source/generation/release identity and conservative liabilities. Existing host files are not all root-owned; do not silently repurpose them.
8. Rehearse rollback/restore, then execute only the reviewed Devnet activation/canary sequence. Record real wallet/chain receipts and accepted-send/restart evidence.
9. Keep each unverified owner/data/provider/scale case open until its actual evidence exists. Do not declare all Devnet flows accepted from a successful Standard launch alone.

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

Additional Mainnet items: listing burns, boosts, nonprogram trading, Quick Buy, purchase calls, automatic trade-referral commissions, genuine historical reserve data, initialization/LUT/retry/canary funding, guardian drills, backup/rotation/endurance and actual cold-owner/release approval. The **15 SOL ceiling includes the protected 3 SOL reserve**. The historical 5.969142050 SOL proposal is partial, not a final approved budget. Do not activate, deploy or spend Mainnet funds while Devnet remains open.

## Evidence and current limits

- Full earlier local security checkpoint: 2,492 passes across the four layers; later source changes still need final affected-file checks.
- Real PostgreSQL source/restart check: 39 unique cases passed and retained quote/receipt/source digest matched after restart.
- Real Devnet read-only Standard simulation passed: 1,199 bytes, two zero signatures, 274,935 compute units and 36,147,368 lamports simulated creator debit. **Nothing was signed or sent.**
- Devnet host candidate, source/image verifier and isolated keyless bootstraps exist. The final reviewed image and live mounts/activation are not complete.
- No live signing or fund movement has occurred in this implementation pass. The live Devnet preview is still build `e30643dd`; Mainnet was not activated.
- Reference files: `docs/superpowers/plans/2026-12-15-devnet-functional-completion.md`, `config/devnet-live-acceptance-2026-12-15.json`, `docs/devnet-live-acceptance-2026-12-15.md`, `docs/evidence/devnet-recovery-inventory-2026-12-15.json`, `docs/evidence/devnet-standard-native-simulation-2026-12-15.json`, `config/mainnet-acceptance-plan.json`.
