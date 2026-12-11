# Devnet wallet, token-data and X-claim fixes — 11 December 2026

**Superseded application identity:** the subsequent [`ddb123b7` Phantom post-approval follow-up](devnet-phantom-post-approval-followup-2026-12-11.md) is deployed. It retains the fixes below and adds validated cross-realm SIWS bytes, exact attempt cleanup and visible connection errors. Physical owner acceptance remains pending.

Release **`ddcc8df9f6d0fa1273ddf1304ffcb72174d53992`** was deployed on Devnet in image **`sha256:1ecb9958bd91b6488003e5c94f7dd91de2488e9b8df505c22b83e0ba4a118e5a`**, from `/opt/funded-vip-devnet/ddcc8df9-wallet-token-x-fixes/compose.json`. It addresses three reproduced frontend defects reported during the owner's walkthrough. Mainnet remains untouched.

- **Phantom sign-in:** focus reconciliation and a late automatic wallet restoration could invalidate an explicit combined sign-in. Passive discovery, reconciliation and connect events now defer while any explicit provider is pending. Cancellation, manual disconnect and account changes retain their invalidation behavior.
- **Token data:** the token page discarded a successful independent confirmed-market response when a reserve/mint snapshot failed. Devnet now consumes that history. Unknown decimals, token quantities, prices, supply and holdings remain unavailable; pool history is labeled from observed pool trades, and late previous-token responses cannot repaint a new token.
- **X claims:** narrowly validated HTTP 409/503 original-only X responses retain their pending metadata. Claim and claim-all keep an uncertain original pending. Preparation no longer tells the user to approve before any wallet prompt exists: approval instructions start at the provider call and switch to original-receipt verification after signing.

The fixes do not change transaction builders, original-byte recovery, blockhash policy, funding/fee limits, source admission, QA controls or Mainnet activation. They submit no financial test transaction.

## Scope still requiring a live owner check

The missing Phantom approval for **ESCLG4** is not established as resolved. Read-only diagnostics identified mint `Cpo1Zn6t6nWJY6ruGhVwUqAS3Q4yXybBftv2VgBvnzv6`, 12 eligible unfunded X sources, 14 previously paid sources, and no new X wallet attempt or signature in the selected snapshot. The two recent indexing schedules were holder schedules. Before a wallet prompt, preparation revalidates finalized source history; a browser preparation window of 120 seconds and a server actor deadline of 240 seconds were observed in source. No private actor-stage timing was available, so the exact live bottleneck is not asserted. No original was retried or replaced for this diagnosis.

The owner-reported Quick Buy has a verified native receipt in [the buy evidence](evidence/devnet-owner-quick-buy-22PQ-2026-12-11.json); confirmation of the buyer wallet remains separate from these fixes.

## Verification

The reproduced regressions failed before their fixes. An initial consolidated root suite passed 1,347 tests with zero failures/skips; the latest focused root run passed 34 tests with zero failures/skips after the final wallet/progress changes. Independent review reran 14 new regressions and found no remaining material issue. The production build, CSS budgets, syntax checks and source-size budgets passed. The final full root suite passed **1,350/1,350**, zero failures/skips, after all source changes. Overlapping suite counts are not added together.

Live physical Phantom sign-in and X payout remain owner checks. Public page/API checks and injected browser failures are identified separately from native financial acceptance.

## Deployment and rendered verification

All **2,914 Git source blobs** were verified before the server build; all **1,042 selected shipped runtime/script blobs** matched the exact commit in an isolated, network-disabled, read-only image inspection. The 13 retired backend files remained absent. Build settings select Devnet with Mainnet disabled. The release preserved the prior Compose tip for rollback, took the existing Devnet release lock, and recreated only the app, its three workers and the dependent tunnel. Database, RPC gateway/cache and price signer retained their physical identities.

Public status/health/launch-config/build settings returned HTTP 200 with the new revision, healthy/ready state and Devnet settings. At **14:06:35 Bangkok time**, all nine Devnet services were running, all eight configured checks were healthy and zero container restarts were recorded. All seven Mainnet container ID/image/start-time tuples remained identical. Six deployed Rewards/Explore/Portfolio desktop/mobile smoke cases passed, with zero failures/skips/flaky cases. [Deployment evidence](evidence/devnet-wallet-token-claim-fixes-deployed-2026-12-11.json).

The actual old release reproduced the reported token-data defect in an isolated browser: injected snapshot failures hid the confirmed trade despite a 200 history response. On the deployed fix, the same failure preserved the buy, signature, SOL volume and trade count while keeping unverified quantities, price and chart unavailable. A separate normal browser context rendered the price, market cap, four holders and the exact buy. The fault was applied only to test contexts, never to the owner's browser or server. [Before/after rendered proof](evidence/devnet-token-data-fault-recovery-2026-12-11.json).

The owner was asked to refresh the normal Phantom browser, connect once and inspect the existing ESCLG4 claim before starting another. Physical wallet and payout confirmation remain pending; no successful ESCLG4 payout is claimed by this release.
