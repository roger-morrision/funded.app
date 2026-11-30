# API and RPC feed performance

Public display reads use the existing live hub and browser WebSocket channel.
Cold reads for an exact topic share one background request. Refreshes have a
four-request concurrency limit, failed reads back off, and cold HTTP callers
wait at most 1.5 seconds before receiving a retry response. Existing snapshots
keep their original age; stale responses never become fresh just by being read.
Authorization and cookie-bearing requests bypass shared HTTP snapshots.

The Mainnet trader board reads its persisted incremental ledger immediately and
starts indexing in the background. Its `syncedAt`, `stale` and `refreshing` fields
describe the index state. These fields do not establish a financial entitlement.

Committed product trade pages and durable trade wake records issue coalesced
display invalidations. Only demanded topics refresh. The existing periodic
refresh repairs missed hints, including hints from another process. A hint is
never accepted as payment, settlement or eligibility evidence.

## Measurements

`GET /api/live/status` exposes bounded API/background and refresh latency
histograms (count, mean, maximum, approximate p50/p95), queue depth and oldest
snapshot age. These counters contain no wallet, token, query or credential labels.
The gateway's private `/metrics` adds separate queue-wait and provider latency
histograms, per-method latency and active/waiting request counts. The existing
admin RPC health response includes aggregate queue/provider latency.

Run `node scripts/benchmark-feed-performance.mjs tmp/feed-performance.json` to
compare the current snapshot path with the baseline Git revision. Set
`FUNDED_BENCHMARK_BASE` to a specific baseline commit after committing the change.
The benchmark uses loopback HTTP and a synthetic 30ms dependency; it does not
measure deployed RPC speed. See [measured local results](evidence/feed-performance-2026-11-29.json).

## RPC capacity and scheduling

The scheduler preserves the global request-start interval, independent block and
submission pacing, concurrency limits and queue bounds. Ready interactive reads
can pass history reads waiting for a method deadline. Requests waiting at least
two seconds gain priority to avoid starving history. Already running requests
are not preempted. Transport failures and unknown submissions are not retried by
the scheduler. Mutable balances and statuses remain outside the history cache.

Conservative provider defaults remain active. Set `FUNDED_RPC_READ_RPS` (integer
1–1000) and `FUNDED_RPC_MAX_CONCURRENT` (1–16) only to a budget provisioned for the
chosen provider. The private gateway runner applies these settings to its start
budget and socket pool. Public fallback retains its own conservative budget.
No provider plan or billing configuration is changed by these source changes.

## Optional provider account notifications

Configure the API service with `FUNDED_LIVE_ACCOUNT_WS_URL` pointing to a private
provider WebSocket endpoint and `FUNDED_LIVE_ACCOUNT_SUBSCRIPTIONS` containing a
JSON array of `{ "address": "<account>", "mint": "<mint>" }` (at most 64 unique
accounts). The existing gateway WebSocket supports signatures only, so it cannot
be used as this endpoint. Keep provider URLs in deployment secrets.

The account feed checks the HTTP RPC network, subscribes at finalized commitment,
emits display invalidation hints, and unsubscribes on shutdown. Provider SDK
reconnects and periodic display scans cover interrupted notifications. The
WebSocket notification itself is not a verified cross-provider state snapshot.
Without this explicit configuration, committed-trade hints and periodic refresh
continue to drive the browser feed.

The buyback worker attempts one eligible source per cycle, rotating sources so
one timeout cannot starve peers or extend a cycle by several request deadlines.
Unknown outcomes retain reconciliation guards and source backoff. Deferred
sources report degraded execution readiness while the worker remains operational.

## Acceptance and rollout

Run `node --test tests/readiness/feed-performance.test.mjs` on Node 24, the API
startup/shutdown regressions, `npm run check` and `npm run build`. Deploy matching
reviewed API and gateway images to Devnet, retain the existing provider budget,
then compare p95, queue wait, provider time, cache-hit counts, 429s and snapshot
age under the same load. Tune capacity after these measurements. Confirm
finalized financial outcomes independently before any Mainnet activation.

An unfinished application release may be replaced with `funded-release.mjs
replace-pending <prepared-id> <reason>`. This requires matching project, origin,
runtime settings, signing references, limits and on-chain program pins. The
running images, public identity and environment must match the pending manifest;
the accepted rollback image and both image/front-end preflights must be available.
The old journal is archived before replacement. Full acceptance still gates the
new release; a failure retains the accepted state and recorded rollback target.
This path cannot perform a program cutover or alter financial configuration.

Fresh rollout status: [Devnet evidence, 29 November 2026](evidence/devnet-performance-rollout-2026-11-29.json). The gateway is live; the app candidate passed 66 focused Node 24 tests but remains held because the recorded rollback image is unavailable and another repair changed the running buyback-worker image. Live financial execution and Mainnet acceptance remain unverified.
