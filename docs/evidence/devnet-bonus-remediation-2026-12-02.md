# Devnet bonus remediation

## DNET-01: paired activity and common USD rankings

The legacy `lamports-v1` reader correctly refuses to compare SOL lamports with
paired token raw units. The runtime selects that reader when
`FUNDED_DAILY_BONUS_PAIRED_ENABLED` is absent. Removing the quote gate or omitting
the paired launch would pay an incomplete ranking.

The existing completed-window `common-usd-v2` path requires all launch coverage,
finalized settlement attribution, exact paired-token conversion to funded SOL,
and finalized historical Pyth price proofs obtained through the private Helius
Mainnet reader. Its reviewed quote mapping supports native SOL and the configured
network's USDC mint. Other quote mints remain blocked pending a reviewed price
mapping; a similarly named token is insufficient.

The code now also uses that verified USD evidence path for provisional current
rankings. Current slices end at a fixed observed timestamp and require finalized
chain time to reach that timestamp. Their SOL checkpoints live in a separate
in-memory store; completed-day indexes and winner snapshots remain separate.
All three ranking categories remain unavailable while any conversion, coverage,
or price proof is missing. No live ranking creates an assignment or payout.

Live activation still requires verifying the actual on-chain quote mint, setting
`FUNDED_DAILY_BONUS_PAIRED_ENABLED=true`, and providing a private
`FUNDED_HELIUS_MAINNET_RPC_URL_FILE` accepted by the historical price reader.
Backfill paired settlement history, complete exact conversion/funding evidence,
and review the completed December 1 snapshot before accepting recipient credits.
Existing reserved/paid snapshots retain their original scoring policy and source
assignments; activation must not rerank or reassign them. These prerequisites
were not executed by the local code changes.

## DNET-06: overlapping legacy QA snapshot

The daily worker previously admitted pending `qa5m:` snapshots after the active
schedule switched back to daily. The queue now isolates daily and QA schedules
in both directions. Historical snapshots stay in the ledger for audit.

Explicit execution also detects an already assigned source before funding reads,
receipt cleanup, or payment work. It marks the conflicting snapshot
`reconciliation-required`, preserves its immutable evidence, and keeps the
original assignment and paid snapshot untouched. Automatic work therefore does
not keep retrying that conflict.

For the existing `qa5m:2026-11-30T17:00:00Z@b6718b24253c` record, retain the paid
November 30 source assignment. If a replacement QA snapshot is needed, use the
existing hash-bound review/reconciliation flow with its original QA cohort and
verified finalized evidence. A stale row with an on-chain reservation requires
proof review rather than replacement of its frozen source. No remote ledger
mutation or historical reassignment was performed here.

## Read-only activation preflight (02:30–02:34 UTC)

The finalized curve for E1W087 proves its quote mint is Devnet USDC
`4zMMC9srt5Ri5X14GAgXhaHii3GnPAEERYPJgZJDncDU`. The reviewed conversion pool
mapping is `BT8wc5m9pkTQ1wwVYTzsqrBwSYWxuPEQ4t8ZwHcwd7SR`. Finalized ProgramData
hash `8620382101dbb144a0cc5f3af1ce5c7f861f3766b8a75a127010b6444c3c9fc0`
matches the actual running app's pin; the older local runtime seed contains an
outdated pin and must not replace the current one.

The current app has no paired reader flag, paired worker flag, conversion flag,
historical price file or conversion lookup-table setting. Read-only PostgreSQL
inspection found no `v3TokenBonusScans`, `v3TokenBonusSources` or
`v3TokenBonusConversions` rows. On-chain, this mint has neither a token ledger nor
a frozen automation record. Its curve creator-fee token account holds 590 raw
USDC units, below the paired worker's default collection threshold of 1,000.
No existing paired settlement or missing conversion receipt was established by
this preflight. Uncollected fees are not eligible settled-fee bonus sources.

The existing private historical provider file
`.secrets/devnet-release-verification-20261129/verified-historical-provider.url`
passed the current historical price reader for both SOL and USDC before
December 1 at 12:00 UTC. These representative proofs establish provider
capability; every actual ranking event still needs its own valid price proof.
Ignored evidence files contain no RPC URLs or secret values:

- `tmp/claims-review-2026-12-02/bonus-activation-preflight-readonly.json`
- `tmp/claims-review-2026-12-02/bonus-remote-preflight-readonly.json`
- `tmp/claims-review-2026-12-02/bonus-price-preflight-readonly.json`

## Concrete activation sequence for review

1. Deploy the tested source changes while retaining the current Devnet program
   ID, current ProgramData pin, store mounts and existing authority handling.
   Compare against the actual remote `/opt/funded-vip-devnet/20261201/compose.json`;
   the old local runtime seed is historical evidence, not a replacement config.
2. Mount the verified historical provider file privately in the app and set
   `FUNDED_DAILY_BONUS_PAIRED_ENABLED=true` and
   `FUNDED_HELIUS_MAINNET_RPC_URL_FILE=/run/secrets/helius_bonus_price_rpc_url`.
   `compose.daily-bonus-paired.yml` describes only this reader/secret activation.
   The app must retain `FUNDED_API_ONLY=false` for its automatic daily worker.
3. Allow the USD reader to complete finalized history and settlement backfill
   for the full cohort. A trade-only paired window does not require a frozen
   fee-referral record; actual settled sources still do. Do not manufacture a
   zero-value settlement, skip the paired launch, or substitute spot prices.
4. Review the new December 1 snapshot's immutable USD evidence, all-category
   rankings, source manifests, exact funded SOL and original source assignments.
   Use the existing authenticated `POST /api/daily-bonus/snapshot` with
   `{"day":"2026-12-01"}` to resume capture if needed. Execute the reviewed
   window through the existing authorized execution path, then independently
   compare every recipient's finalized credit with its exact leaf amount.
   Existing snapshots remain on their recorded policy.
5. Observe `/api/daily-bonus/dashboard`: all-category provisional rankings must
   cover the full cohort and report their finalized slice timestamp. An
   incomplete source conversion, coverage gap or invalid price must keep ranks
   unavailable. Each live tick verifies at most eight new quote mints, eight
   SOL history pages/eight transactions, and four paired trade pages/eight
   transactions. Paired settlement scans separately allow one head page and one
   backfill page, with eight actual transaction proofs across those phases.
   Each verified source transaction atomically persists its source and cursor
   before the next RPC. A staged head cursor cannot report complete coverage
   until it reaches the previously committed head. A fixed slice and its
   verified checkpoints survive incomplete
   ticks and the 20-second UI deadline; only complete evidence advances the
   slice. Generation changes withdraw obsolete results and stop follow-on RPC
   calls. An already-started provider read may finish where its transport does
   not support cancellation; historical-price fetches receive AbortSignal.
   Stalled old work cannot prevent next-day indexing.
6. Enable future paired fee signing only after reviewing its separate effect:
   `FUNDED_V3_PAIRED_TOKEN_WORKER_ENABLED=true` starts the app's internal paired
   worker, and `FUNDED_V3_TOKEN_CONVERSION_ENABLED=true` permits conversions.
   This conversion flag also activates categories 6 and 7, so review those
   budgets before setting it. The worker is started by
   `startApiFinancialWorkerServices`, not by a separate compose service.
7. For signed conversion, supply a verified
   `FUNDED_V3_TOKEN_CONVERSION_LOOKUP_TABLE` covering the pinned pool's fixed
   accounts; verify its finalized contents and exact unsigned transaction size
   before signing. The helper's legacy fallback does not establish that a full
   conversion packet fits. Keep the default collection threshold unless a
   separately reviewed policy justifies changing it: collecting the current
   tiny balance merely to force a source can introduce an unconvertible pending
   settlement. Newly settled fees require full backfill, a deterministic
   category-5 conversion receipt, oldest-first exact SOL attribution and exact
   reward-vault funding before payout eligibility.

The current Devnet conversion path uses the pinned WSOL/USDC pool and existing
reviewed buy instruction builder. The missing offline Mainnet public-sell
capture reported by an unrelated local conversion test is a test-fixture gate;
it is not evidence that this Devnet quote is unsupported. No program upgrade,
flag activation, remote ledger write, conversion or payout was performed by
this preflight.
