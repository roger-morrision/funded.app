# V3 fee-funded $RICH buyback and burn

Product workflows: [all-page guide](product-guide.md). Documentation scope and dated evidence: [index](README.md).

## Current execution rule

For pre-migration support and the separate contract activation gate, see [$RICH market lifecycle](rich-market-lifecycle.md). The source supports the bonding curve and PumpSwap; the deployed contract must be reviewed and upgraded before curve automation is enabled.

The coin's saved buyback share of collected creator fees accrues in dedicated V3 program vaults. The current new-launch default is 5% of gross creator fees. Existing coins retain their recorded rates. It is not 5% of trade volume. This budget buys $RICH; the separate [agency budget](marketing-agency-policy.md) buys and burns the launched coin at its saved milestones.

The normal aggregate trigger is **5 SOL** of verified eligible allocations. A bounded Devnet QA profile can lower it; the API/dashboard displays the active value. Rent, holder/X obligations, unrelated funds and spent allocations are not eligible balances.

Execution requires the approved current program, finalized collection/settlement proofs, vault backing and a verified $RICH market quote/route. Quote age, liquidity, slippage and spend protections still apply after the trigger is met. Finalized purchase and burn receipts must prove the expected vault debit and token supply/account changes.

The Devnet executor also has a separate **10,000-lamport (0.00001 SOL) minimum per source order**. Smaller allocations remain in their program vaults and appear as `below-minimum-order`, rather than executable queued purchases. The worker skips these unsigned orders; transactions that already have a signature remain eligible for reconciliation. `/api/buyback/status` exposes the floor as `minimumOrderLamports`. This order floor does not change the aggregate trigger or mark retained funds as spent.

Home and Buy & burn show eligible SOL, trigger, last verified execution timestamp and transaction evidence. An allocation, queued order, full progress bar or historical burn under another code hash does not prove current execution. Mainnet is a separate reviewed release.

Sources: [worker policy](../server/v3-buyback-worker-policy.mjs), [quote](../server/v3-buyback-quote.mjs), [transaction](../server/v3-buyback-transaction.mjs), [proof](../server/v3-buyback-proof.mjs), [dashboard](../server/v3-buyback-dashboard.mjs), [QA minima](devnet-qa-minimums.md).

### Trade wake-ups, aggregation and execution limits

Verified in-app trades wake the worker in addition to its one-minute recovery scan. A wake-up does not bypass collection, saved-policy settlement, market or custody checks. Buyback remains a separate protected purchase-and-burn transaction.

`FUNDED_V3_BUYBACK_AGGREGATION_ENABLED=true` permits a same-mint aggregate of two to 32 remaining collection budgets. Every source settlement/allocation is independently reconstructed; the receipt ID binds the source list and round. One atomic vault debit is attributed in deterministic source order against frozen budgets. Individual and aggregate submissions exclude each other while a signed result is pending. Partial purchases preserve the exact unspent source balances. Different mints and beneficiary categories are never combined. This application path does not require a new program instruction; enabling it still requires exact-source Devnet receipt verification.

Per-order spending defaults to at most 1 SOL and the daily cap to 5 SOL; `FUNDED_V3_BUYBACK_MAX_ORDER_LAMPORTS` and `FUNDED_V3_BUYBACK_DAILY_CAP_LAMPORTS` configure positive safe integer lamport limits. The daily budget includes verified finalized debit plus maximum debit reserved by every unresolved signed order, and is checked again inside the signing-state lock. Market liquidity/slippage controls may further reduce an order. These are execution caps, not changes to the saved fee percentage.

`FUNDED_V3_BUYBACK_MAX_WAIT_SECONDS=0` disables age-based execution by default. An explicitly configured wait may permit an old finalized source to execute below the aggregate trigger, only with `FUNDED_V3_BUYBACK_AGE_MIN_LAMPORTS` (default 0.01 SOL) and every existing market/custody gate. The minimum wait is one hour, or five minutes with explicit Devnet QA minimums; the maximum is seven days. An aggregate requires every participating settlement to satisfy the age condition. Age-triggered execution queues only the selected source.

`FUNDED_V3_BUYBACK_DYNAMIC_FEES=true` simulates compute consumption, adds 15% headroom within the network maximum, and selects a recent priority-fee observation capped by `FUNDED_V3_BUYBACK_MAX_PRIORITY_LAMPORTS` (default 10,000 lamports). Fee and setup-rent reserve checks use the final message. Simulation errors fail before signing.

New signed intents save blockhash expiry and the immutable receipt address. Recovery can rebuild only after finalized block height exceeds expiry and signature history, confirmed transaction and receipt-account reads all show absence. The same receipt ID is retained and old signatures remain audited. Older incomplete intents require manual reconciliation.

Public status returns within its bounded proof-wait budget while background verification continues. `lastVerified` is explicitly historical (`fresh:false`) and cannot authorize execution. The worker uses authenticated `?wait=worker` to wait for the full bounded scan. Budget summaries distinguish allocations meeting the order-size minimum from retained smaller balances; meeting the size minimum alone does not establish market execution readiness.

`refreshing` is true only while the matching custody scan is pending, including the first scan before any historical result exists. The browser follows pending verification with up to thirteen additional reads two seconds apart, within an overall 30-second deadline. This covers the server's 25-second scan deadline. Failure stops those follow-up reads; route cancellation or a newer load prevents stale responses from replacing the current view.

Optional burn-history discovery has a separate five-second deadline after custody verification. Slow history returns `historyStatus:unavailable` with existing finalized app receipts, without discarding current vault proofs. An unavailable history lookup is not evidence that no burns have occurred.

## Historical executor evidence

> **Retired V2 procedure.** The worker and Compose commands below describe an earlier implementation. They are historical evidence, not instructions or activation status for the current V3 executor above.

The Devnet worker selects only settled, mint-verified creator-fee collections under an onchain-verified launch policy. It checks the pinned mint-router bytecode, source router header and spendable balance, the configured $RICH mint, and the verified SOL PumpSwap pool. The fee-router payout, protected buy, and SPL `BurnChecked` are signed by separate authority/operator wallets in one versioned Solana transaction. It persists the signed transaction and deterministic claim ID before broadcast. A completed receipt requires a finalized claim record, exact router debit, exact $RICH supply reduction, and an independently verified refund of unused swap input to the source router.

The worker is enabled only by `compose.buyback-worker.yml` with `SOLANA_CLUSTER=devnet`. Its dedicated Devnet operator key is mounted from an ignored local secret file. The address lookup table is configured in ignored `.env.deploy`. The public receipt index is `/api/buyback/status`; the buyback page reads that index, not browser-local preview records.

## Finalized checks on 2026-09-29

| Source launch mint | Router payout | Returned | Net fee-funded input | $RICH burned (base units) | Atomic buy + burn | Refund |
| --- | ---: | ---: | ---: | ---: | --- | --- |
| `GnWAfDUXzQYayqpsc2qZnrYBtuaPN42CjrXuD9AWzwjB` | 355 lamports | 4 lamports | 351 lamports | 340,173 | [`4MEDE4…`](https://explorer.solana.com/tx/4MEDE4Yztp4J4PvaGxEkV7iXs7Wzb2u4jzi8hYU819wLJne8Nb1di3QosVGYBTfGMJmBkMxquLgzcoUQcTKjyEes?cluster=devnet) | [`28SWYJ…`](https://explorer.solana.com/tx/28SWYJVmsGsXtEYg362Asvun6eAwYuMpvN6PLaHr9zKaoCNPZnsQypfFHXeqVrc9x2iuraL69QhdFfFUxwwVWDwK?cluster=devnet) |
| `7QYn6EnJWVkEZK9E4Qe8KAVqPX1xKQSuiKMKd1dE7rSg` | 1,477 lamports | 15 lamports | 1,462 lamports | 1,420,467 | [`3S6ZXH…`](https://explorer.solana.com/tx/3S6ZXHo5EH1uemFwXXqfEGsKUpaa4uWVpws84biAQQNKrRyzXLCJVN9q5yBRZyPUA1ZVhSDAqsW7kihVJsdiwyH9?cluster=devnet) | [`65u1Wg…`](https://explorer.solana.com/tx/65u1Wgqwvkjwb9bxfHnHdNW9AyDXHuPFB11JbUqKpFGSyosJks4t94iRBXDbsxpf4rTTJYHkHLZhw9ZzrTXv52F2?cluster=devnet) |

The former buyback receipt verifier independently checked finalized transaction metadata, exact source-router debits and refunds, mint claim records, the `BurnChecked` amounts, the pool's token debit, and the executor's zero net token balance. That command is no longer available. The two recorded transactions reduced $RICH supply by exactly 1,760,640 base units. The recorded remaining 6 and 23 lamports were held by their respective source routers as rounding residue, awaiting another accrual.

## Mainnet gate

The current V3 executor uses the program vault as the PumpSwap authority and burns through program CPI; the operator signs execution and pays transaction fees and one-time account rent separately. It does not temporarily transfer the buyback budget into the operator wallet. Devnet execution does not authorize Mainnet: keep Mainnet readiness false until the separate deployment, approved program bytes, audit, market route, execution permissions and receipt verification have been reviewed.
