# Devnet continuation results — 11 December 2026

Operational backup release `e318c20eff57aaf154b468cf88321b8153b99ce7` is deployed as two Git-LF, hash-pinned Python files under `/opt/funded-vip-devnet/tools/e318c20eff57aaf154b468cf88321b8153b99ce7/`. The application remains on verified release `728a9bfa`. At **10:23:48 Bangkok time**, all nine Devnet services were running, all eight configured health checks were healthy, and all original container IDs and image IDs were retained. All seven Mainnet container ID/image/start-time tuples remained unchanged. No Mainnet configuration, deployment, key or transaction action was performed.

## Backup and restore completed

The backup command previously selected a retired project/storage layout and required the independently versioned price signer to match the app revision. It now admits the actual current Compose configuration, images, mounts and process identities; takes the existing release/backup locks; drains and stops only the exact Devnet writer containers; retains the database, ledger and signer journal together; and resumes those original containers even after partial failures.

The final live check restored **28 tables and 17,507 rows**, matching the stopped source database fingerprints. Reward-ledger and signer-journal archive file hashes also matched their restored copies. The disposable PostgreSQL container used **network none, read-only root, 512 MiB memory with no extra swap, one CPU and a 384 MiB PGDATA tmpfs**, with no live/host/anonymous data mount or public port. It was removed after verification. Production data was never restored from the backup.

The first live snapshot also passed its database/file check, but external probes found Cloudflare 530/1033 while the app remained healthy. Restarting the same tunnel restored its edge registrations. A separate local Docker experiment reproduced the app/tunnel namespace lifecycle boundary. The final tool now refreshes the exact dependent tunnel after app recovery, validates its new shared network namespace, and uses Docker Compose's exact runtime namespace hash. The second live run passed with **automatic tunnel refresh and namespace verification**, followed by public build/health/launch/X readiness checks and desktop/mobile page checks. The first outage lacked a pre-restart namespace inode capture, so its exact cause is not asserted from that observation alone.

Both snapshots, prior source versions and failure evidence remain retained. The final private backup directory is `/opt/funded-vip-devnet/backup-20261211-network-resume-restore`; only verification metadata and hashes are published here.

| Verification | Result |
|---|---|
| Final backup/archive/admission/namespace regressions | 17 passed, zero failures |
| Actual local PostgreSQL/FILE recovery rehearsal | 32 distinct cases across the recorded suites; synthetic data and keys; 24 tables / 13 rows |
| Previously Windows-skipped custody case | Passed separately on isolated local Linux; 38 focused cases passed, zero skips |
| Source checks | Both Python files compile; source budgets pass for 2,222 maintained files; no baseline increase |
| Deployed Rewards, Daily and Airdrops pages | Six desktop/mobile checks passed, zero failures/skips/flaky results |
| Post-resume collector | Fresh `ready` heartbeat after resume, 61 candidates checked, zero settlement errors |
| Disposable restore cleanup | No restore container remains |

These are clean stopped-state backup and isolated restore results. Forced termination after an accepted live financial send, rotation, full host recovery and long storage endurance remain separate acceptance cases.

## Additional native evidence

- Reverified the genuine December 7 community drop: **28 current native payment accounts and 28 finalized delivery receipts**, totaling 29,999,999,999,992 token base units, match the retained immutable manifest. This does not reacquire its historical eligibility bank or create a fresh migration lifecycle. [Community evidence](evidence/devnet-historical-community-2026-12-11.json).
- Reverified **five ordinary 86,400-second Daily credits and two ordinary hourly holder credits** from retained originals. Those historical Daily snapshots used the older direct-only referral policy. Complete current-policy ranking/cutoff/history evidence and a fresh full-day journey remain open. The prior broad description of ordinary payouts as unverified should be read with this narrower, verified historical scope. [Historical evidence](evidence/devnet-historical-daily-holder-2026-12-11.json).
- The current common-USD provisional index progressed and reached an observed **61/61 launch slice**. The separate pool field deliberately remained awaiting finalized common-USD coverage; no indexing/economic change was warranted.
- At finalized slot **531766719**, **17 exact pending leaves in 17 still-reserved bitmap cycles** remained unpaid. Two native reserves covered their **29,412 lamports**, and all 17 original source funding transfers had verified earlier. All three recipient accounts were still absent. Expiry grace had elapsed, but every reservation remained active; no expiry transaction was attempted. These checks bind native commitments, not an independently reacquired full ranking history. [Commitments](evidence/devnet-daily-commitments-2026-12-11.json), [final refresh](evidence/devnet-daily-final-2026-12-11.json).
- **Subsequent authorized funding and payout closeout:** the existing Devnet QA wallet initialized all three recipient accounts once. The ordinary worker then paid **all 17 original leaves**. An independent native audit verified **17 finalized transactions**, **29,412 lamports of exact recipient credits and vault debits**, **85,000 lamports of payout network fees**, paid bitmap state and matching ledger/public records, with zero pending or duplicate leaves in the selected set. All seven Mainnet and nine Devnet physical identities remained unchanged, with eight healthy Devnet checks and no restarts. [Funding and complete payout results](devnet-daily-recipient-funding-2026-12-11.md), [native audit](evidence/devnet-daily-payouts-verified-2026-12-11.json), [final service identities](evidence/devnet-daily-funding-service-identity-2026-12-11.json).

## Owner actions

Recipient account funding and verification of all 17 original Daily payouts are complete. At **12:10:41 Bangkok time**, the explicitly authorized existing Devnet QA wallet funded all three exact accounts with **329,600 lamports each**. Principal plus fee was **993,800 lamports / 0.0009938 SOL**. The finalized transaction, refreshed original commitments and complete payout proof are retained in the [funding packet](devnet-daily-recipient-funding-2026-12-11.md). No further owner action is needed for this set.

1. **X claim:** complete the real X OAuth/receiving-wallet journey and every required wallet-paid approval; retain all fee and whole-claim net evidence.
2. **Quick Buy:** the owner reported a successful Phantom-extension purchase for mint `22PQnuHWfXVeAKn7M2MZ8DUhUv8MntupPSa9YVrcmJHc`. Its December 11 **13:22:06 Bangkok time** buy is now independently native-verified: 399,813,033.005911 tokens credited, 0.5 SOL trade spend including market fees, 0.005 SOL app fee, 0.000005 SOL network fee and 0.000767350 SOL token-account rent deposit; exact total wallet debit 0.505772350 SOL. Buyer `ER7zhtSwfSu7B5Wb7uFwnWSZPLMmezmSXieY5JyLFzXC` differs from the connected walkthrough wallet `2act…KZrP`. Confirm that buyer was the wallet used in the other browser before closing owner-journey acceptance. On-chain data verifies the buy; UI Quick Buy attribution remains the owner's report. [Native receipt](evidence/devnet-owner-quick-buy-22PQ-2026-12-11.json). No repeat purchase is needed.
3. **Admin withdrawal:** use the allowlisted wallet and single-use email code for the bounded fixed-destination operation and receipt checks.

## Continuing engineering and evidence gates

A user-requested **30-minute automation** is active in this chat to advance authorized work with parallel subagents. It can fix, verify and deploy Devnet changes, maintains the remaining-task/evidence handoff, and preserves Mainnet as read-only under the user's existing boundary. It records owner-only blockers and is explicitly prohibited from repeating the completed recipient funding or competing with an in-progress financial operation.

- Fresh accepted-send crash/restart/timeout/duplicate recovery needs an admitted source. The selected Cpo and Bk sources have zero eligible unspent allocation and unresolved native history/automation coverage. Cpo has 212 projected rows against the unchanged 128-row/30-second bound; Bk fits the row count but still has unsupported provenance. Counts are not newly asserted liabilities.
- The bought RICH venue is the configured PumpSwap AMM; curve buybacks are disabled. Curve acceptance needs a separately reviewed compatible venue/configuration and case. Buying an unmigrated source coin does not establish the bought asset's curve route.
- Genuine 1,000-recipient eligibility/history/manifests, actual credits and endurance remain open. The incomplete synthetic job and consumed migration remain closed.
- Fresh independently acquired migration archives and wider current-policy financial/operational acceptance remain open. Later balances or compensation do not replace missing historical banks.

## Scheduled maintenance — 11 December, 12:52 Bangkok time

The first scheduled pass refreshed public readiness and the task inventory using independent agents. All nine Devnet and seven Mainnet physical service identities remained unchanged, with eight healthy configured Devnet checks and zero restarts. Devnet launch/X readiness remained ready, while unauthenticated X and admin routes correctly retained their owner gates. Mainnet health/status/launch-config GETs returned 200 on the unchanged nonprogram site; settlement, signing and activation remained disabled. No application source, deployment, service restart or financial operation was performed.

A fresh selected PG/FILE capture at **13:05:06 Bangkok time** still found zero eligible Cpo/Bk buyback rows and zero selected unresolved originals. One local diagnostic omission was corrected: the retained read-only capture now SELECTs `v3MintAutomationInitializations` before projecting it. Earlier omitted-bucket nulls could not establish absence; the corrected selected capture still contains no matching row. Native/archive provenance remains a separate qualification. Cpo still has 212 projected history rows against the unchanged 128-row/30-second bound; Bk has 34 and remains unadmitted.

Two retained ordinary December 8 bonus credits totaling 8,966 lamports were identified as further evidence candidates. A bounded current-verifier probe reached its 40-read ceiling during source settlement-position history verification, so no new complete native/source-history qualification is claimed. Two earlier local harness refusals omitted required read methods and were corrected; they were not demonstrated native transaction failures. The optional missing SOL-credit account represents zero credit and creates no new funding requirement. Production verification remained unchanged.

The master acceptance inventory now reflects the closed 17-payout set and verified stopped-state backup/restore. The automation explicitly closes that payout set, preserves its no-repeat guard and avoids identical blocked probes until relevant inputs change. Owner-only X, Quick Buy and admin journeys, fresh admissible financial sources, authentic historical/migration/cohort evidence and separate Mainnet release/activation gates remain outstanding. [Full scheduled evidence](evidence/devnet-mainnet-maintenance-2026-12-11-0552.json), [retained corrected read-only capture](evidence/devnet-selected-readonly-capture-2026-12-11.sh).

See [completion evidence](evidence/devnet-continuation-completion-2026-12-11.json), [backup source verification](evidence/devnet-continuation-source-verification-2026-12-11.json), and the [preceding application release](devnet-maintenance-release-2026-12-11.md). Both backup Python files must remain colocated. Future use must re-read the current Compose tip and pass the tool's read-only `--preflight` before a maintenance operation.
