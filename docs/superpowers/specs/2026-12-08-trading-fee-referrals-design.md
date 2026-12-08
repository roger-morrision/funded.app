# Three-level trading-fee referrals

The owner confirmed that app trading fees must pay the trader's three-level referral network at the same effective percentages as creator-fee referrals. They also selected full fees across levels 1–3 as the referral Daily bonus ranking score, rather than commission-weighted scores.

The active Devnet publication on December 8 has shared-pool rates 3%, 1.25%, 0.75% and a 20% shared pool: effective collected-fee rates are 0.6%, 0.25%, 0.15%. For a 1 SOL app fee the commissions are 0.006, 0.0025, 0.0015 SOL. Use the published policy, exact integer arithmetic and deterministic retained dust; never substitute historical fallback rates. Rate revisions apply to new quotes.

## Design decision

Accrue funded commissions and let the earning wallet claim in Referrals, matching existing creator-fee referral behavior. Sending every microscopic commission directly in each trade can fail for an unfunded recipient. Instead the user-signed trade sends the aggregate eligible commission to the existing dedicated referral payout wallet, with the remainder to the app trading-fee treasury. The quote freezes the trader's first-touch upline, policy, asset and exact amounts. No additional trading fee is charged.

SOL fees and paired-token fees retain their actual collected asset. A finalized trade, quote identifier, exact same-transaction fee transfers and recipient balances must be proved before creating entitlements. Failed trades create none. Idempotent quote/signature identities prevent duplicate credit. Missing referral levels and integer dust remain with the trading-fee treasury.

Claims use the earning wallet's session and a wallet-paid exact transaction co-signed by the existing referral payout signer. The signed wire must be durable before submission. Pending claims reconcile the original signature; they never create replacement transfers. New liabilities must be protected from unrelated withdrawals. Do not widen treasury signer rules or Mainnet write permissions.

The referral bonus score includes full verified fee activity at all three levels, including app trading-fee receipts. Existing creator-fee sources remain eligible under their saved rules. App fees contribute ranking evidence, not a second bonus funding source. The existing bonus pool, equal category budgets and 50/30/20 rank awards stay unchanged. Add a versioned referral-scoring marker to new snapshots; preserve old snapshot bytes, hashes, eligibility and payments during verification and reconciliation.

## Delivery constraints

Implement for Devnet first. No live deployment, service restart or modification of Mainnet is included without a concrete reviewed activation request. Preserve the previous acceptance work on this branch. Tests must cover all three levels, missing edges, cycles, first-touch timing, exact tiny/large amounts, SOL and paired assets, failed or forged receipts, duplicate events, pending/replayed claims and historical bonus replay. UI copy must distinguish collected fees, owed commissions and verified payments.
