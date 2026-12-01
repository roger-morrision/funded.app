# Remaining Devnet financial acceptance

The tested funded.vip runtime is
`5302f6d73227e85b0502b5bf2234166cfda93658`. The reviewed Devnet program is
`9E7wuzUbNLpauYH5BR6qPmg6mjb5qsZJW96zjLJELfCf`, with finalized ProgramData
SHA256 `8620382101dbb144a0cc5f3af1ce5c7f861f3766b8a75a127010b6444c3c9fc0`.
The current RICH mint remains `C5JFX2W3YtLDmiZeUTcYjfLqXPWmW2GZZC5fbxv7ut64`.
The current app trade fee is 100 bps. No Mainnet activation is included.

## Live X financial replay: passed

The original genuine @JohnTrand83 payout sent 202,878 lamports to
`CZSLsFEzBCEDtdh17s9UfUKpupD6u5BMxQex8aKJdHu6` in finalized transaction
`5uX4Sxs96cuVk3eqz14B9eoGG6oLic5cvYYWWuAWrqhEUmaXNykTgfPyFKJymfj9gi5qYpYkjhGycSLo2PsBFhwa`.

The actual production `createAutomaticRewardChain().submitLeaf()` ran against
live finalized Devnet accounts using the original Merkle allocation and the
cycle's actual saved cutoff/payout times. It returned `alreadyPaid:true`, the
same signature, and a verified 202,878-lamport receipt. Signing and broadcasting
callbacks were guarded to throw; neither was called.

The original payment PDA had already been legitimately reclaimed. The cycle
remained permanently closed (`reserved:false`, distributed = total = 202,878).
An unsigned simulation of the original payout instruction with its exact
Merkle proof reached the deployed handler and rejected with
`RewardReserveExceeded` (6025), which enforces the closed-cycle condition.
Payment-PDA absence, cycle bytes and recipient balance remained unchanged.
The recipient's before/after balance was 1,202,878 lamports; delta: zero.

Parent independently repeated these live checks. This establishes financial
service idempotency and deployed-program replay protection. No HTTP claim POST
was made: the genuine browser X session was visible, but its receiving-wallet
ownership session was signed out. Authenticated HTTP replay is outside this
completed financial-layer check.

## Full community airdrop: preparation fix and retest pending

The earlier `LB6rNw4sDAvb8CqbSywzncMWudNz4p3bYVjcmHEQx6N` drop closed at
25/26 recipients; index 6 expired without landing. Its immutable deadline and
historical accounting remain unchanged.

The new test reuses the already verified atomic QA launch
`5N6CB7Jy48pQRbdLPcJziwD5jtLsqT3w7o6G8DhcAtY6`, with its genuine 30,000,000
token community reserve. No additional launch/mint is required. Read-only
preflight found 26 genuinely eligible RICH owners and no prior migration/drop.
Completion plus migration must remain within a 1 SOL debit cap, including the
current 1% app fee, bounded network fees, rent and slippage. The live service
alone owns snapshot preparation, opening and recipient payment journals.
The claim window remains 300 seconds from the actual migration.

The existing in-app QA claimant funded the existing QA creator with exactly
1 Devnet SOL; the internal transfer cost 5,000 lamports and finalized as
`5QNa7EhjQ3qzGytR23pxqh9YH4DiokV3YyiRDzvNxLXPKrLgsHc27e2U2sgzJkjHtJ4i7pRUSrH378HEgxs9ooiS`.
No personal wallet or service-authority funds were used for this preparation.

The 5N6 completion purchase finalized as
`3oviyLgwoQUcbDRnS38fZPByrjvSKVjBqnFfjfqEvL2Y66E1u5A9qRFvk6VoMyiAb7wg9aRXYGZW7CGBqQV9ZhRs`.
Payer debit was 857,961,912 lamports, including an exactly verified 8,494,623
lamport app fee. Pump migrated automatically; no duplicate manual migration
was sent. Its original migration transaction was
`31FBwqpK3fHdavVPFh9WZJMsCN9TbCYw7kUVCTMFXAf5LwGLiihznLGNMyd88pzvQcU378bQHHi1A4g2xJP27rRx`,
slot 528281583, blockTime 1796122380; the immutable expiry was 1796122680.

This attempt did not pass: snapshot preparation finished at 10:58:07.640 UTC,
307.640 seconds after migration and 7.640 seconds after expiry. No drop opened
and no recipient was paid. The genuine snapshot had 26 leaves totaling
29,999,999,999,991 base units, with 9 base units of rounding dust. Its base bank
was 98 slots after migration, requiring 94 produced-block reads. At the existing
2.5-second block pacing, those reads alone cost approximately 235 seconds.

Subsequent local and actual-container read-only traces found the indexed bank
path healthy (27 account addresses and a single complete 28-account bank), with
no largest-account or program-account fallback. These traces do not establish
whether a transient index delay occurred during the failed attempt.

The targeted follow-up screens canonical-pool candidates before unnecessary
primary-RICH/service work and checks funded pending pools more promptly. It
preserves all RPC rate/concurrency limits, exact replay coverage and the saved
deadline. The already verified AMGDP QA launch is reserved for the retest;
the historical 5N6 manifest will not be rewritten.
