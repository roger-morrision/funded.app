# Devnet Daily recipient funding

The owner authorized the existing Devnet QA wallet, `47W7HSNkRYeTax4FeeVeDnFK747BCzhtFzeBSz9zgyhc`, to fund these three recipients. At **12:10:41 Bangkok time (05:10:41 UTC)**, funding finalized at slot **531793623**. Each account received **329,600 lamports**; the total principal was **988,800 lamports**, the fee was **5,000 lamports**, and the exact QA-wallet debit was **993,800 lamports (0.0009938 SOL)**.

The single [Devnet funding transaction](https://explorer.solana.com/tx/3WuqLTX76szv3aL7hfQSUei1M8kR8RAfTbB3LjLNPZ2E6Bb8191eFFBLeiKg95nrUbdSXzN38kSTvfb6MQiK7Zzv?cluster=devnet) contained exactly three System transfers. Its original signed message was retained before submission and subsequently verified against the finalized transaction. A read-only recovery check reverified the same receipt without resubmitting. [Funding evidence](evidence/devnet-daily-recipient-funding-2026-12-11.json).

## All 17 original Daily payouts verified

The ordinary worker retried the original December 8–10 commitments after funding, without a restart, manual payout trigger or changed manifests. All 17 reached the persistent ledger and public publication. The final independent native audit verified **17 distinct finalized payout transactions**, **29,412 lamports in recipient credits**, exactly matching **29,412 lamports of reward-vault debits**. The payout transactions incurred **85,000 lamports** of network fees, separately reconciled to their fee payers and stored admission proofs.

| Recipient | Verified payouts | Reward credits (lamports) | Final account balance (lamports) |
| --- | ---: | ---: | ---: |
| `HZdygnYG7QzGnUsWB9oJSQzGVLDknzf8hvc4f5ELTQbV` | 8 | 11,998 | 341,598 |
| `jyc6nduhF4WYBGEiPm4zLukK9UhhSnqGRy1BJRs3xEL` | 2 | 3,587 | 333,187 |
| `xePyT1fp26gbjpfhMdAarKKy1DvK6si6JpmMw9QdNZR` | 7 | 13,827 | 343,427 |
| **Total** | **17** | **29,412** | **1,018,212** |

Every originally unpaid leaf matched the signing-time preflight, native source funding, immutable day/snapshot/root/cycle/reserve/vault identity, original verified bitmap attempt and exact stored batch member. The audit reconciled each native message, fee and whole-transaction balance change, then checked finalized paid bits at bank slot **531797919**. Ledger and public records agreed with **zero pending or duplicate leaves in this selected set**. All three balances equal their account funding plus the exact reward credits, with zero other net movement. [Full native payout proof](evidence/devnet-daily-payouts-verified-2026-12-11.json).

The first audit read encountered the public Devnet RPC's rate limit; the retained refusal preceded a successful paced, read-only audit of all 17. That successful audit made 24 RPC reads and created or submitted zero transactions. The scope is the original committed payouts; full ranking/cutoff history, current-policy eligibility recertification and fresh full-day journeys remain separate acceptance gates.

At **12:27:23 Bangkok time**, all seven Mainnet physical container ID/image/start-time tuples and all nine Devnet tuples still matched the pre-funding baseline. All eight configured Devnet checks were healthy, with zero restarts. Public status, health and build settings returned HTTP 200 on release `728a9bfa676cb7648fa6260c51661cf183996ad7`. Mainnet received no deployment, restart, configuration/database change or transaction. [Final service and readiness evidence](evidence/devnet-daily-funding-service-identity-2026-12-11.json).

## Original requirements and refreshed preflight

At finalized Devnet slot **531766719** on December 11, 2026 at **10:23:12 Bangkok time (03:23:12 UTC)**, all three recipient accounts were absent. The same finalized account read confirmed **17 reserved, unpaid Daily reward commitments totaling 29,412 lamports**.

| Devnet recipient address | Unpaid leaves | Reserved rewards (lamports) | Quoted account funding (lamports) |
| --- | ---: | ---: | ---: |
| `HZdygnYG7QzGnUsWB9oJSQzGVLDknzf8hvc4f5ELTQbV` | 8 | 11,998 | 329,600 |
| `jyc6nduhF4WYBGEiPm4zLukK9UhhSnqGRy1BJRs3xEL` | 2 | 3,587 | 329,600 |
| `xePyT1fp26gbjpfhMdAarKKy1DvK6si6JpmMw9QdNZR` | 7 | 13,827 | 329,600 |
| **Total** | **17** | **29,412** | **988,800** |

The quote at **10:23:12.443 Bangkok time (03:23:12.443 UTC)** was **329,600 lamports per account**, or **988,800 lamports (0.0009888 SOL)** total, excluding funding transaction fees. Account funding becomes part of each recipient's Devnet SOL balance. The **29,412 lamports** of existing rewards remain separately reserved in their original cycles. The funding source wallet also pays the applicable transaction fees.

Immediately before funding, the independent refresh at **12:10:06 Bangkok time (05:10:06 UTC)** confirmed all three accounts were still absent and all 17 original leaves remained reserved and unpaid. The native minimum was unchanged. The funding operation pinned the Devnet genesis and deployed program bytes, quoted the fee, simulated the exact unsigned transaction, and rechecked all four account balances before signing. The original roots and reward allocations were retained.

The stable original reward FILE SHA-256 is `0856e065c45dd19703a46285d03ef20e6fa3c9f8d2f50c5c882fe6d97145191e`. The native commitment evidence contains exact source collection signatures, immutable snapshot hashes, Merkle roots and original SOL funding proofs. Its SHA-256 is `ed578f5c0c56306bc25f3729e0f3ce6dacacb37d6bed2d051caf942e74deb59f`. The final refresh SHA-256 is `b4bd0b2c210da27f1ffc698f4ce3eed5718f47c03c80bb6565600af800f3f4f8`. [Final post-backup refresh](evidence/devnet-daily-final-2026-12-11.json), [native commitment evidence](evidence/devnet-daily-commitments-2026-12-11.json), [earlier post-backup evidence](evidence/devnet-daily-post-backup-2026-12-11.json).
