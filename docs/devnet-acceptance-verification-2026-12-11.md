# Devnet acceptance verification — 11 December 2026

Superseded deployment: the [12 December exact-renewal release](devnet-exact-x-renewal-release-2026-12-12.md) is now live. The verification below remains evidence for the earlier release.

Application release `a8e3fb33bc33653cb886969ea1a7a6bf70f8a3f4` corrects Daily policy metadata, adds a bounded retained-original diagnostic, and fixes PostgreSQL purchase-call journal initialization discovered while integrating the concurrent purchase-call release. Mainnet remains read-only.

## Changes

- `/api/daily-bonus` now describes the actual common-USD and three-level referral policy, matching the dashboard. Each historical snapshot exposes its own retained policy; missing policy remains unavailable. The canonical policy construction was extracted without changing calculations or stored data. Independent comparisons of 32 policy combinations produced identical snapshot bytes and hashes.
- The new offline `selectedOriginalCensus` helper includes nested PG prefunding and FILE X attempts. It recognizes actual producer states, distinguishes unsigned prompts from retained approvals/wires, redacts raw identifiers and transaction bytes, enforces fixed input/output bounds, and refuses Mainnet. Recorded verification markers never establish native finality or clear reconciliation. Source admission and proof deadlines are unchanged.
- The incoming purchase-call change registered a PostgreSQL bucket without initializing it. This broke three existing persistence/setup/prefund cases. Fresh and legacy missing/null ledgers now initialize `purchaseCalls` while retaining all financial originals. Two new regression cases and the affected 24-case group passed.

The corrected live census observed 265 selected PG records and 29 diagnostic entries: 23 historical finalized full-wire records, three unsigned outer labels and three nested wallet-approved entries. Entries are not distinct transactions. This does not replace native verification, establish debts, admit a source, or establish an atomic PG/FILE snapshot. The earlier diagnostic's zero-original summary cannot establish absence of nested wallet approvals.

## Verification and deployment

- Final complete root suite: **1,378 passed, zero failures/skips**. New release-focused checks: **26 passed**, including the PostgreSQL cases that failed before the integration correction.
- All 18 new regressions are mandatory in the security inventory. [Exact-release hosted CI](https://github.com/roger-morrision/funded.app/actions/runs/48818163673) passed **1,460/1,460 security cases**, all **1,396 required cases**, with zero failures/skips; application, native Linux custody/runtime identity, readiness and Docker jobs passed. The intermediate incoming integration run had two security failures caused by the subsequently corrected missing PostgreSQL bucket; that run is not recorded as passing.
- Syntax, source-size and CSS budgets, production build, independent source reviews, and isolated image verification passed. Staging verified all **2,937 Git blobs**; the network-disabled, read-only image check verified **1,024 shipped JavaScript files** and the Devnet-only public build settings.
- Image: `sha256:2477f0ee209418b61ecba3b1b0ffb586cf96e7f671b869e512a4b1c703b1ad50`.
- Activation completed **22:52:23 Bangkok time**, using the actual running `d9d62ef3-purchase-calls` Compose tip. The new tip is `/opt/funded-vip-devnet/a8e3fb33-acceptance-verification/compose.json`.
- The release lock, exact predecessor identity and source/image checks were enforced. All seven Mainnet physical identities, four retained Devnet infrastructure identities, application/worker environment and mount bindings, and three exact retained owner funding records were unchanged by activation.
- Live GET verification at **22:53:38 Bangkok time** confirmed corrected active metadata and 30 individually retained snapshot policies. This is metadata verification, not new financial acceptance.

The deployed public smoke passed **76 cases**, with **six prerequisite skips**, zero failures and zero flaky cases. Four skips are local-only developer-wallet checks; two are the Mainnet-only ranking refresh fixture. [Exact coverage](evidence/devnet-acceptance-public-smoke-2026-12-11.json). The initial post-start readiness probes were false during worker warm-up; launch readiness later became true.

The fee collector exposed a separate recurring operational-health defect: its completed-only heartbeat expires during a valid serial scan. The first 62-candidate tick completed with zero errors after about 255 seconds, exceeding the unchanged 150-second health age limit. Subsequent checks again became stale before the next completion. A follow-up corrects explicit advancing-work reporting; it does not label in-progress work completed, mask failures/stalls, raise the age limit, change cadence, or alter financial request ordering.

**Quick Buy owner acceptance is closed.** The owner explicitly confirmed that `ER7z…FzXC` was the purchasing wallet. Together with the existing finalized native receipt and full debit/credit accounting, this closes the reported Quick Buy journey. No repeat purchase or new transaction is needed. [Owner confirmation](evidence/devnet-owner-quick-buy-confirmation-2026-12-11.json).

## Still requires the owner

1. **Exact X approval renewal:** the owner has authorized renewal of the retained `2a2z…BnHK` / `BkLn…WjuB` funding intent for the same three source credits totaling 812,818 lamports. The one-use implementation is merged into `main` and deployed on Devnet. A fresh fee preview and personal Phantom approval remain necessary. The prior approval remains retained, and authorization or deployment alone does not establish funding or payout. [Owner authorization](evidence/devnet-exact-x-renewal-owner-authorization-2026-12-11.json), [implementation and guards](x-approval-renewal-implementation.md).
2. **Real X payout acceptance:** use the matching X identity and receiving wallet, personally approve each required phase, and retain finalized receipts plus all wallet-paid fees and whole-claim net. No finalized ESCLG4 payout is established by this work.
3. **Admin withdrawal:** the successful owner wallet/email-approved 0.1 SOL Devnet journey is now verified, including finalized native debit/credit/fee accounting and its saved original/receipt. Live duplicate/tamper, OTP replay/expiry and recovery tests remain separate. [12 December closeout](devnet-admin-withdrawal-owner-acceptance-2026-12-12.md).

## Continuing evidence gates

Current-policy full-day Daily/holder observation, fresh positive standalone/community claim, genuine historical migration banks and independent archives, genuine 1,000-recipient eligibility/credits/endurance, admitted-source accepted-send recovery on both curve and AMM, authority rotation, full-host recovery and storage endurance remain unverified. Selected history/provenance and original-only admission limits remain enforced. These require genuine evidence and separately admitted cases; they are not solved by manufacturing holders, raising limits, replacing history or repeating closed workloads.

All 17 original Daily payouts and recipient funding remain closed. The consumed migration and incomplete synthetic scale cases remain closed. No owner transaction, financial replay, signature or Mainnet mutation was initiated by this maintenance. Normal background workers continue their existing duties.

See the [remaining acceptance ledger](devnet-mainnet-remaining-acceptance-2026-12-10.md) and [exact expired-approval investigation](devnet-quick-buy-claim-preparation-followup-2026-12-11.md).
