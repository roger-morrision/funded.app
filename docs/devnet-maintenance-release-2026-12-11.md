# Devnet maintenance release — 11 December 2026

**Continuation:** the [subsequent results](devnet-continuation-results-2026-12-11.md) add a deployed backup-tool fix, live quiesced PostgreSQL/FILE/signer restore verification, automatic tunnel recovery, the Linux custody check, and completed native proof for the 17 Daily payouts. The later [`ddcc8df9` application release](devnet-wallet-token-claim-fixes-2026-12-11.md) supersedes the application identity below with wallet/token/X presentation fixes. Mainnet remains untouched.

Devnet release `728a9bfa676cb7648fa6260c51661cf183996ad7` is deployed at **funded.vip** in image `sha256:2bf05ae80a8136ce6b8cd4fbcb68ee5c83ab58a4f2cc8caa8a6e3b28c20f869a`. It runs from `/opt/funded-vip-devnet/728a9bfa-verified-flows/compose.json`, preserving the running `d7e47100-live-acceptance` configuration and rollback material. No Mainnet configuration, deployment or transaction was initiated. All seven Mainnet container ID/image/start-time tuples remained identical before and after the work.

## Fixed and verified

- Daily provisional SOL/common-USD ties now use the same canonical address ordering as immutable payout snapshots. Payout policy and snapshot hashes retain their existing ordering.
- Daily dashboard server time, day, pool ownership and next cutoff use one captured time after awaited reads, preventing a mixed UTC day at rollover.
- Selected-source history can authenticate an exact zero-fee native Pump collection without inventing a funded settlement. The keeper's actual signature, canonical message, router, fee-only balance deltas and optional retained wire hashes must match. The 128-row and 30-second bounds remain unchanged.
- Wallet-paid X receipt lookups use the repository's version-1 read compatibility; exact original message/signature and fee accounting checks remain mandatory.
- Remote Phantom Quick Buy guidance now names the current app host, keeping Devnet users on funded.vip.
- The standalone airdrop observer can check an existing recipient's canonical drop and Merkle proof. Closed drops cannot report claimable allocations. Already-claimed results report **API-observed status and payment address only**, without a verified amount or new payout claim.
- Browser smoke checks wait for the actual deep route and optional navigation modules to mount before inspecting controls.

## Verification and deployment

| Check | Result |
|---|---|
| Full root unit/browser fixtures | 1,334 passed; zero failures/skips |
| Explicit security inventory | 1,416 passed, including all 1,354 required regressions; zero failures/skips |
| Pinned production integration | 180 passed, all 176 required; one optional Linux file-custody case skipped on Windows |
| Latest observer/history corrections | 27 focused cases passed; overlaps other suites and is not added to their totals |
| Source/build budgets | Syntax checked 1,920 JS files; 2,221 maintained files within source budgets; CSS budget and Vite production build passed |
| Independent review | Source and deployment procedure reviewed; identified proof/authenticity issues corrected and re-reviewed |
| Exact server source | All 2,888 Git blobs verified before building; all 830 shipped backend/script files matched in the image and actual app container |
| Public deployed browser smoke | **76 passed, six prerequisite skips, zero failures or flaky cases**, across desktop/mobile |
| Public readiness | Devnet build identity, health, launch readiness, X readiness and anonymous identity/admin gates checked |
| Daily API | Current 86,400-second day and cutoff aligned; common-USD pool remains explicitly awaiting finalized coverage |
| Final health, 02:27:48 UTC / 09:27:48 Bangkok | Nine services running, eight configured checks healthy, zero restarts; tunnel has no health check |
| Mainnet and retained Devnet infrastructure | Seven Mainnet identities unchanged; DB/cache/gateway/price signer identities and retained mounts unchanged |

The first archive staging attempt detected Windows CRLF conversion and stopped before service mutation. The failed candidate was preserved; the replacement delta was generated from raw Git blobs and fully verified. The fee collector had one startup fetch failure and temporarily lacked a heartbeat during its first successful scan. It became healthy without restart or a relaxed health threshold after checking 61 candidates with no settlement errors. QA source fencing and root control remain OFF on all four app/worker roles.

The production integration's first invocation lacked its required fixture environment. The final successful run supplied the existing authentic, hash-pinned public market capture and ELF artifacts; their three hashes matched before and after. No replacement fixture was fabricated. CodeGraph/CCE tools and CLIs were unavailable; `cce index` and `cce savings` could not run. No hosted CI result is claimed for this release.

## Still needs the owner

1. **Wallet-paid X claim:** sign in with the matching real X account, bind the receiving wallet and review each required setup/funding/payout approval. Retain finalized signatures, all wallet-paid network fees and whole-claim net. The bounded pre-release inventory found 15 deferred listing candidates and two funded rows without complete wallet-fee proof fields; these are investigation leads, not certified entitlements. Signed or uncertain originals remain reconciliation-only.
2. **Quick Buy:** complete one owner-selected, bounded Devnet purchase through the normal wallet flow, verifying finalized SOL spend, token credit, fee and recovery. Remote-mobile users should open **funded.vip** inside Phantom.
3. **Admin Operations withdrawal:** use the allowlisted wallet and single-use emailed code for the bounded fixed-destination operation; retain exact debit, fee, credit and audit receipt, and verify duplicate/tamper rejection.
4. **Any new funded acceptance case:** first admit its exact source, current costs and limits. The previously consumed migration and incomplete scale cases remain closed; this maintenance release does not renew their funding or reopen them.

## Remaining engineering and evidence gaps

- Ordinary 24-hour Daily cutoff/history/rank/credit and integrated production-policy holder observers remain unverified. Current dashboard consistency and fixture cutoffs do not prove a live midnight payout cycle.
- Fresh native standalone/community claim, complete independently acquired migration archives and genuine delivery acceptance remain open. The cleaned migration's expired window and missing independent archive cannot be repaired with a later snapshot.
- Accepted-send crash/restart/timeout/duplicate recovery remains unverified on both curve and AMM. The bounded pre-release selector found no eligible unspent source in its approved QA mints.
- Genuine 1,000-recipient eligibility/history/manifest, recipient credits and whole-worker endurance remain open. The synthetic SOL case is closed at 948/1,000; USDC never started. Its partial archive still refuses and lacks final report/metrics.
- Selected Cpo's 212-row history still exceeds the unchanged 128-row/30-second bound. Remaining unsupported legacy funding/reward/FILE states require exact native original, account and manifest joins; record counts are not new liability findings.
- Whole-service failure boundaries, authority rotation, storage endurance and independently witnessed financial backup/restore remain broader acceptance work. Missing authentic historical banks remain missing.

No manual QA financial transaction was initiated during this maintenance task. Normal background workers continue operating. The source fixes, read-only diagnostics and historical/fixture tests do not certify a new financial case.

See the [deployment and final acceptance evidence](evidence/devnet-maintenance-release-2026-12-11.json), [local source verification](evidence/devnet-maintenance-source-verification-2026-12-11.json), and [dated Devnet/Mainnet inventory](devnet-mainnet-remaining-acceptance-2026-12-10.md). Mainnet's selected release gates and 14 unverified live financial cases remain outside this Devnet deployment.
