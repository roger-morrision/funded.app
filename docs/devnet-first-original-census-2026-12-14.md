**Devnet preserved-original census — 14 December 2026**

The offline census found **136 distinct complete signed transaction wires**, **45 distinct partial or unsigned wires**, and **zero malformed wire fields** in the preserved PostgreSQL/FILE snapshots. This establishes retained bytes and signature consistency only. It does not establish native finality, accepted-job completeness, old-process retirement, or permission to resume producers.

The private PostgreSQL dump was restored into a new network-none, tmpfs-backed disposable PostgreSQL container. All 28 public-table row counts and sorted-row SHA-256 digests matched the prior verified restore: 19,729 rows, including 1,884 canonical ledger entities. The exact reward FILE hash was verified before inspection. No live RPC, SSH, financial operation, or runtime/test/application-source edit was performed.

The [aggregate evidence](evidence/devnet-first-original-census-2026-12-14.json) includes backup hashes, full family counts, log observations, methods and explicit limitations. The exact row/attempt pointers, signatures, transaction bytes and log candidates remain in a separate matrix beside the protected private backups. Its SHA-256 is `46a077ba8a1dbf9af3e2265ef5ab9524c5ebc63ce0ae14d8260647e6f4e10def`. Directory ACL readback showed protected inheritance and zero broad-principal allow rules.

The table measures rows or attempt records. Receipts, parent rows, shared bitmap references and aliases overlap; adding its rows does not count unique transactions. “No original” means that named row has no recorded original identity; it includes queue, metadata and unsigned-expiry states and does not imply an accepted payment was lost. Status labels are saved claims, never newly verified outcomes.

| Family | Rows | Saved statuses | Full wire | Shared wire | Partial wire | Signature only | Preparing without original | No original | Malformed |
|---|---:|---|---:|---:|---:|---:|---:|---:|---:|
| FILE.communityDrops | 27 | absent 27 | 0 | 0 | 0 | 19 | 0 | 8 | 0 |
| FILE.dailyBonus.bitmapPayoutAttempts | 52 | verified 52 | 52 | 0 | 0 | 0 | 0 | 0 | 0 |
| FILE.dailyBonus.payments | 303 | absent 197, paid 106 | 0 | 0 | 0 | 303 | 0 | 0 | 0 |
| FILE.dailyBonus.payoutAttempts | 106 | verified 106 | 0 | 106 | 0 | 0 | 0 | 0 | 0 |
| FILE.dailyBonus.payoutGroups | 53 | paid 53 | 0 | 0 | 0 | 53 | 0 | 0 | 0 |
| FILE.dailyBonus.receiptCleanup | 39 | absent 39 | 0 | 0 | 0 | 0 | 0 | 39 | 0 |
| FILE.freshQaBonusTransactions | 2 | finalized 2 | 2 | 0 | 0 | 0 | 0 | 0 | 0 |
| FILE.rewardPools | 53 | assigned 39, available 14 | 0 | 0 | 0 | 53 | 0 | 0 | 0 |
| FILE.schedule.bitmapPayoutAttempts | 10 | verified 10 | 10 | 0 | 0 | 0 | 0 | 0 | 0 |
| FILE.schedule.cleanupTransactions | 6 | absent 6 | 0 | 0 | 0 | 6 | 0 | 0 | 0 |
| FILE.schedule.payments | 78 | paid 78 | 0 | 0 | 0 | 78 | 0 | 0 | 0 |
| FILE.schedule.payoutAttempts | 36 | verified 36 | 6 | 30 | 0 | 0 | 0 | 0 | 0 |
| FILE.schedule.receiptCleanup | 29 | absent 29 | 0 | 0 | 0 | 0 | 0 | 29 | 0 |
| FILE.schedules.holder | 7755 | deferred 7657, indexing 34, paid 23, skipped 41 | 0 | 0 | 0 | 23 | 0 | 7732 | 0 |
| FILE.schedules.x | 6 | paid 6 | 0 | 0 | 0 | 6 | 0 | 0 | 0 |
| PG.adminWithdrawalIntents | 2 | finalized 2 | 2 | 0 | 0 | 0 | 0 | 0 | 0 |
| PG.appTradeReferralPayments | 18 | paid 18 | 18 | 0 | 0 | 0 | 0 | 0 | 0 |
| PG.boostPayments | 9 | absent 5, finalized 4 | 0 | 0 | 0 | 4 | 5 | 0 | 0 |
| PG.boostReceipts | 7 | finalized 7 | 0 | 0 | 0 | 7 | 0 | 0 | 0 |
| PG.collections | 56 | collected 54, no-fees 2 | 0 | 0 | 0 | 56 | 0 | 0 | 0 |
| PG.community.approve | 1 | finalized 1 | 0 | 0 | 0 | 1 | 0 | 0 | 0 |
| PG.community.close | 19 | finalized 19 | 0 | 0 | 0 | 19 | 0 | 0 | 0 |
| PG.community.open | 24 | expired-unlanded 3, expired-unsigned 2, finalized 19 | 0 | 0 | 0 | 19 | 0 | 5 | 0 |
| PG.community.open.expiredAttempts | 10 | absent 10 | 0 | 0 | 0 | 10 | 0 | 0 | 0 |
| PG.community.payout | 337 | expired-unlanded 1, expired-unsigned 7, finalized 329 | 0 | 0 | 0 | 329 | 0 | 8 | 0 |
| PG.community.payout.expiredAttempts | 1 | absent 1 | 0 | 0 | 0 | 1 | 0 | 0 | 0 |
| PG.communityReserveReceipts | 62 | absent 62 | 0 | 0 | 0 | 62 | 0 | 0 | 0 |
| PG.developerTokenReleases | 8 | finalized 7, ready 1 | 0 | 0 | 0 | 7 | 0 | 1 | 0 |
| PG.launches | 62 | absent 62 | 0 | 0 | 0 | 62 | 0 | 0 | 0 |
| PG.listings | 4 | listed 4 | 0 | 0 | 0 | 4 | 0 | 0 | 0 |
| PG.v3AgencyExecutions | 10 | finalized 10 | 0 | 0 | 0 | 10 | 0 | 0 | 0 |
| PG.v3BuybackOrders | 45 | finalized 43, queued 2 | 43 | 0 | 0 | 0 | 0 | 2 | 0 |
| PG.v3CommunityFunding | 54 | finalized 54 | 0 | 0 | 0 | 54 | 0 | 0 | 0 |
| PG.v3CreatorRewardFunding | 34 | awaiting-wallet-signature 3, finalized 31 | 0 | 0 | 0 | 31 | 0 | 3 | 0 |
| PG.v3CreatorWalletPayout | 17 | finalized 17 | 0 | 0 | 0 | 17 | 0 | 0 | 0 |
| PG.v3HolderRewardFunding | 45 | finalized 45 | 0 | 0 | 0 | 45 | 0 | 0 | 0 |
| PG.v3MintAutomationInitializations | 4 | account-ready 4 | 4 | 0 | 0 | 0 | 0 | 0 | 0 |
| PG.v3OperationsPayout | 54 | finalized 54 | 0 | 0 | 0 | 54 | 0 | 0 | 0 |
| PG.v3ReferralPayouts | 33 | finalized 33 | 0 | 0 | 0 | 33 | 0 | 0 | 0 |
| PG.v3Settlements | 54 | finalized 54 | 0 | 0 | 0 | 54 | 0 | 0 | 0 |
| PG.v3XClaims | 23 | paid 23 | 0 | 0 | 0 | 0 | 0 | 23 | 0 |
| PG.v3XClaims.payment | 23 | paid 23 | 0 | 0 | 0 | 23 | 0 | 0 | 0 |
| PG.xWalletPrefunding.funding | 3 | wallet-approved 3 | 0 | 0 | 3 | 0 | 0 | 0 | 0 |

There are also four PostgreSQL community control rows, excluded from the 381 community execution actors. Empty financial families are listed explicitly in the JSON; absence from this snapshot is not proof that no legacy actor ever accepted work. The normalized launch and collection tables mirror ledger records and were not counted twice.

The FILE contains 7,761 schedules: 7,755 holder schedules and six X schedules. Their saved statuses are 29 paid, 41 skipped, 7,657 deferred and 34 indexing. All 78 declared schedule manifest leaves have payment entries. There are zero FILE X-wallet attempt entries and zero schedule expiry-attempt entries in this capture. Dormant schedule metadata does not establish completeness of accepted work.

Cross-store matching prevents several false missing-original findings:

- All 23 PostgreSQL X-claim payment references match complete wires retained elsewhere in the captured stores.
- All 136 bitmap payout references resolve to matching complete group originals: 30 schedule references and 106 daily-bonus references.
- Of 78 schedule payment references, 36 have retained complete wires; **42 do not**. Of 303 daily-bonus payment references, 106 have retained complete wires; **197 do not**.
- The 368 current community execution signatures, 11 expired community attempt signatures, ten agency execution signatures and seven developer-release signatures have no complete wire in these captures. Their original transactions require archival retrieval and exact ownership/lifetime/outcome checks.
- Three X-prefunding funding entries share one context. Each retains a wallet-approved partial original; none provides a complete original here. No replacement or further signing is authorized by this census.

Across every PostgreSQL payload and FILE root, the recursive navigation scan found 1,599 distinct well-formed signature references. Of these, 1,463 have no matching complete wire in the captures. This broad count includes external/reference transactions and duplicated evidence structures; it is **not** a count of accepted app jobs, unpaid obligations, or failed payments. Stored message/wire hashes checked against available bytes showed zero mismatches.

| Observed actor surface | Candidate persisted families | Remaining coverage gap |
|---|---|---|
| App and embedded workers | Launch, settlement, funding, recipient, admin, referral, reward FILE, community and developer records | No complete accepted-request or embedded-worker job census |
| Agency buyback worker | Agency execution journal | Ten signature-only current originals; process/log completeness unproved |
| Fee collector | Collections, settlements and category funding | Collection/settlement originals largely signature references; source/job attribution unproved |
| Buyback worker | Buyback orders | 43 complete originals and two queued rows; accepted-work coverage unproved |
| RPC gateway | No dedicated accepted-request journal captured | In-flight and previously forwarded requests not enumerated |
| Price signer | Buyback records are only indirect candidates | No dedicated signer request/completion journal captured |

These six actor roles come from the preserved pause manifest. The mapping identifies candidate stores and does not establish exclusive process ownership or an exhaustive producer inventory. Every retirement/admission verdict remains false.

All six preserved Docker logs were parsed locally with bounded vocabulary matching and well-formed signature-candidate correlation. They contain 20,093 lines and 4,956,772 bytes. App logs yielded 18 distinct candidates, agency logs ten, and buyback logs two; every candidate appears in the snapshots, and only one has a retained complete wire. Other retained role logs yielded no candidates under that matcher. Keyword hits and absent candidates are not accepted-work evidence. Rotation, earlier logs and unlogged work remain unknown. See the [log preservation evidence](evidence/devnet-first-log-preservation-2026-12-14.json).

Recovery still requires original-only native reconciliation for the specific archived transactions and all accepted actors, including retrieval of signature-only originals, verified current custody/program/policy/account state, genuine source/provider history, complete accepted-work disposition and independently established producer retirement. Snapshot labels and synthetic tests cannot supply those facts. No financial acceptance or producer restart is certified.

Publication note: tracked census artifacts contain only whitelisted schema vocabulary, aggregate counts and hashes. A preliminary terminal-only schema probe emitted dynamic mint-map keys; those identifiers are excluded from the tracked artifacts.
