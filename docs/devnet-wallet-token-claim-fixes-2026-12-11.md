# Devnet wallet, token-data and X-claim fixes — 11 December 2026

Source fixes address three reproduced frontend defects reported during the owner's Devnet walkthrough. Deployment and live verification are recorded below after activation. Mainnet remains read-only.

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
