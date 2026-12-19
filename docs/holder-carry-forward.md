# Holder payout carry-forward

Owner decision (19 December 2026): small holder shares carry forward per holder instead of
being paid as tiny transactions.

- Off unless `FUNDED_HOLDER_CARRY_FORWARD=true`. Minimum `FUNDED_HOLDER_CARRY_MIN_LAMPORTS`
  (default 1,000,000 lamports = 0.001 SOL, allowed 1,000–100,000,000). SOL holder pools only.
- At preparation (`server/reward-scheduler.mjs`), each holder's pro-rata share plus that
  holder's unpaid carried shares is paid if it reaches the minimum. Otherwise the share is
  recorded on the schedule as `carry.out` and stays in the reward vault, unreserved, as part
  of `remainderAmount`.
- A later schedule that pays a carried share lists it in `carry.in`; the source schedule's
  `carry.consumed[wallet]` names the payer schedule, so a share is paid at most once.
- If every share in a period is below the minimum, the schedule becomes `carried` (no
  on-chain cycle) and its pools are assigned to it.
- The payment proof (`server/v3-automatic-payment-proof.mjs`) checks
  `manifest + remainder = proved holder funding + carried in`, with every carried share
  matched to its source schedule (`server/holder-carry.mjs`).
- Holder payouts are automatic only. Manual claims (creator fees, referrals, X) keep their
  existing claim minimums.
