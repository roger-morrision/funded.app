# Remaining Devnet financial acceptance

The tested funded.vip runtime is
`ff8bb74d9cda27c5d400038f095d1506040e22ca`. The reviewed Devnet program is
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

## Full community airdrop: passed (26/26)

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


The AMGDP retest demonstrated the preparation improvement: its real migration
was at 11:13:44 UTC and preparation completed 69.469 seconds later, compared
with 307.640 seconds for 5N6. The opening finalized, but serial delivery reached
only 16/26 recipients before the original 300-second deadline. Claimed base
units were 29,999,969,356,270; ten missed allocations totaled 30,643,721 and
rounding dust was 9. This attempt remains failed and its deadline is unchanged.

The subsequent c16f22a release permits two fresh deliveries concurrently within
the existing eight-leaf page, promptly wakes unopened prepared drops and adds
durable payer fee/rent reservations. It retains the protected 3 SOL floor,
transaction-specific finalized proofs, exact-byte uncertain retries, existing
RPC pacing and pre-broadcast balance checks. Verification passed 117 focused
community checks and 347 security cases (324 required), followed by independent
financial review. The pinned Devnet image is
`sha256:5a1dc52f8099140d3e6ce83f22354bf3343397ee3aaf6cd914b6b35b8408ffa2`.
All seven Mainnet container identities/images/start times remained unchanged.

The third retest uses the existing J4 QA launch, not a new mint. A transient
public API 520 stopped its first preflight before any transaction was signed;
the saved empty intent was resumed after public health/config/reserve checks
returned 200. Its genuine completion purchase finalized as
`5vB3BpjZgyssSk8yw1ZAtKqk37hLLTnNseRrDjqMcWS2m1MeRA3yN8myk6EWHS3bAG2cwtpJdpCUbgkpvsJN9CH`,
with debit 860,466,870 lamports and exact app fee 8,519,425 lamports. Pump
migrated automatically in
`4u76NUL8gZ9QpithBq6vdYAwfQswvhBaiytPb8hf7Xs8VDLcDuwWB7puocJzqCGJBDBTpoEDNAmz55rUe8cDKzwN`,
slot 528295414, blockTime 1796125706; immutable expiry 1796126006.
The third test also failed: 18/26 finalized, with eight allocations never
signed. Independent atomic-bank and transaction verification bound all 18
payments to the frozen recipients/amounts/indices. Claimed base units were
29,999,969,424,719; missed allocations total 30,575,272 and dust remains 9.
Preparation completed after 74.801 seconds; the opening was recorded after
98.618 seconds. Fresh preflight before each journal, quoting/signing and receipt
verification still exceeded the available window with two consumers.

The next bounded change raises fresh consumers from two to four within the
same eight-leaf page. It changes no fee, proof, RPC pacing, deadline or payer
reserve policy. Recovery still runs first and all four started tasks must drain
before another tick. Four-contender tests cover capacities of one, three and
four to prove atomic reservations cannot over-admit costs near the 3 SOL floor.

A fresh current-policy QA launch was necessary because no unused registered
native-SOL launch retained the current 300-second policy. Mint
`AQHBrTj4GqCgJ9yid9SXAjYi4FCiGrjGJ3PmGeJEwMGK` launched and registered in
`hYuRkRh2AgLmg3PDo1KM1MnGZXVLHQE2mudeZW4rF25Y24RbpCEGAhmGgqvd3B27pcANyVewkJBgbPTHQRtarJk`.
It requested one QA transaction signature and zero message signatures; payer
debit was 36,124,193 lamports, within its 0.1 SOL cap. The first Node-only
attempt stopped before signing because its metadata-origin build substitution
was absent; the successful run used the same deployed Vite origin replacement.
No product validation was weakened. The AQ migration/completion ran on release
`fee0cd9fb8fca4a6d317c86dc557acc3c3efa3b2` after 348 security cases (325 required)
passed. Completion `2o1xb6Gnd3CK6Yoz43J9S3ZrMeZtJfpKvVKJCDBEeu7RPXfLiP3TNmJkyBCp9ci1w8CUcoCBnZkR6pfWKRVLPUPY`
debited 860,466,870 lamports with exact 8,519,425 app fee. Real migration
`3uvJg3oj2PqS8XbeEhm91tQk4Rz1PTVnqbSASpMs4xaHpq5XjHpNvUPZVWFTUEvDvJYgpcQsERixCSpFsjFbUzeA`
was at slot 528298767/time 1796126512; immutable expiry 1796126812.

This attempt failed at 16/26, despite preparation improving to 61.103 seconds
and opening to 84.851 seconds. All 16 canonical payment accounts and finalized
transaction deltas verified exactly; ten allocations never landed, with no
signed unknowns. Cached journal index 7 lagged its actual finalized payment;
independent evidence established it was paid. Claimed base units were
29,999,969,356,270, unpaid allocations 30,643,721 and rounding dust 9.
Four-way contention increased average journal-to-sign time from J4's 7.287 to
15.662 seconds. Raising concurrency alone did not solve the bottleneck.
The follow-up reduces duplicated common verification and setup work in fresh
bounded waves, preserving each payment's individual financial guards.


The fresh-wave implementation passed 137 focused community regressions and
367 security cases (344 required), with no failures/skips. Independent financial
review passed 93 additional focused checks and found no remaining actionable
issue. Shared proof failures drain even nested outstanding receipt/status reads;
shared quote failures drain all rents/blockhash reads. Each next group reads a
new bank and setup, while every journal keeps its individual original guards.
The delivery-only scan also skips unprepared launches before live RICH lookups;
a fail-first regression reproduced eight irrelevant lookups and now observes zero.

The next existing test launch is
`8po6fTmjFUdZKFWs23vxfeA6bYFYeeaQF5Mjofe6iTCU`, registered in
`2PF6MLduozab4c9cNsETBwtrbsjjmpZX9cZF5xU95nqznKfS84u1zh39f6GRA5pRdPPfGfibcwfijUWoQ7Vy5yVu`.
Again, one QA transaction request, zero message requests and exactly 36,124,193
lamports of launch debit. Its immutable current-policy reserve is already funded;
the full migration/delivery retest is pending pinned deployment.


The fresh-wave retest on `fb9535d372a3aba68d7403d4c26e6644df467a65` improved to
24/26 but still failed. Migration was slot 528304525/time 1796127898 in
`28h9CNrsF2w7j1i5bATMKwJV6SMGWGg7jVv7JEBTcdwk5cHKrWpwjSnknjY7zMCHo3KvUUhPMiGYFteqjFwUmmcL`;
immutable expiry 1796128198. Completion
`AKcPEohQbanJmhNVYHsx6ZENuaYL4syDroy3eGSbEopb75iQnACK6Wedm2jqGPGaZujsuT54psPc2Nv1VVwjZYH`
debited 860,466,870 lamports with the exact 8,519,425-lamport app fee.

Independent finalized-bank and transaction proofs verify all 24 payments;
indices 24 and 25 were never journaled/signed. Claimed base units were
29,999,999,939,877; missed allocations totaled 60,114, plus 9 dust. The prior
page finished at 12:29:45.585 UTC, just 12.415 seconds before expiry.
No other pump-migration drops were live, so competing long-window manifests
are not the cause. A separate-process read-only trace of the actual deployed
common verifier took 2.309 seconds warm/2.861 cold; the live worker's remaining
individual RPC work and queue contention still consumed its submission window.

The next reviewed change defers only fresh, exact-acknowledged successful
broadcast observation. It retains wire, reservation and pending status until
full finalized transaction/PDA proof. Openings, saved signatures and errors
retain immediate reconciliation. Simultaneous identical genesis/blockhash-
validity reads may coalesce within a wave; balances, fees and account proofs
remain independent. Fresh unsigned recipients take priority over cursor-wrapped
saved proofs, while existing recovery priority and post-expiry proof remain.


The narrow submission implementation passed 147 focused regressions and all
377 security cases (354 required), without failures/skips. Independent review
confirmed no financial blocker. Real SDK transport tests prove four journals
make one simultaneous genesis/validity request each, while retaining four
physical fee quotes and independent balance/CAS checks. Exact fresh-ACK tests
retain wire and reservation with zero paid/finalized claims; default, opening,
error, mismatch, saved-signature and expired recovery paths keep full proof.

The next registered QA mint is
`9NKzb2dNCn8Ghdjvt2gAXPAovDsNV1vJXFYrzhYqT4nc`, launch receipt
`qYnq1GnWoVH6v2MvrH59XzjcM9GVbwJz9kiixY9WycpNqN8yggZXWMMMna7hayFkUVecmiRCwmc1CyV8VsRsMPk`.
It used one transaction request, zero messages and 36,124,193 lamports. The
current RICH revision 15 and exact ProgramData hash were independently checked
after 8po. Authority balance was 9,125,842,478 lamports; even conservatively
counting all 180 historical community rows at 10,100,000 lamports each leaves
7,307,842,478 lamports, above the protected 3 SOL floor. The next full delivery
and app journal/reservation reconciliation remain live acceptance gates.


## Final live acceptance

The pinned funded.vip Devnet runtime is
`ff8bb74d9cda27c5d400038f095d1506040e22ca`, image
`sha256:6912fbf30a2c1813eacb5c97c65c5b860f9448f1397807a8ef4d574d6b2233d9`.
All 26 genuine recipients received their exact frozen allocations. The last
payment landed at 12:55:58 UTC, 62 seconds before the immutable 12:57:00 UTC
cutoff. All 26 canonical payment accounts and transaction-specific finalized
token deltas verified independently. Claimed and allocation sums both equal
29,999,999,999,991 base units; the remaining 9 are rounding dust.

All 26 app journals subsequently finalized against those same signatures,
slots, recipients and amounts. Every payment reservation and the opening
reservation released; the last app proof completed at 12:58:51.481 UTC.
Post-expiry work was confirmation of existing payments, without new payouts.
The successful full proof artifact is
[the final acceptance evidence](../../evidence/devnet-community-complete-2026-12-01.json).
Historical failed manifests and deadlines remain unchanged.

A final direct finalized-bank check retained the exact reviewed ProgramData
hash and RICH revision 15. Authority balance was 9,087,940,103 lamports. Even
counting all 207 historical execution rows at the maximum conservative
10,100,000-lamport liability leaves 6,997,240,103 lamports, above the 3 SOL floor.
All seven Mainnet container IDs, images and start times and richpad.fun public
health remained unchanged. The testing-wallet route stays publicly disabled.

Git/app deployment and Devnet financial acceptance are complete. X financial
service/program replay passed with zero extra signing or sending. The separate
authenticated X HTTP repeat has not been exercised because the original
recipient wallet session is unavailable; it remains explicitly unverified in
readiness records. Mainnet activation is outside this release.
