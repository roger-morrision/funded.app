# On-chain display feed

The same subscription, repair, snapshot and browser-delivery pipeline runs on Devnet and Mainnet. Financial readers, trade construction, payment proof and reward eligibility continue to read and verify their own chain state.

## Operation

1. Verified launches/listings and actively viewed tokens determine tracked mint, curve, pool and vault accounts. Active pages have priority. Invalid records and other-cluster records are excluded.
2. Finalized provider account notifications update a bounded display store and invalidate dependent live snapshots. A 250 ms coalescer combines bursts. An event arriving during a read schedules another read.
3. Batched finalized HTTP reads repair dropped notifications every 30 seconds, including silent disconnects. SDK WebSocket reconnection restores subscriptions. Startup failures retry with bounded exponential backoff and jitter.
4. `/api/tokens/:mint/onchain` shares a decoded display snapshot. Account-cache hits require all accounts at one context slot; inconsistent or expired sets fall back to a batched read with `minContextSlot`. A provider cannot replace state with an older slot, even when a newer event arrives during the read.
5. `/api/live` pushes snapshots to browsers. Token pages redraw indicative price and market-cap values from the shared snapshot and retain the direct display reader during older-server upgrades.

## Configuration

Configure each deployment for its own `SOLANA_CLUSTER` (`devnet` or `mainnet-beta`). Use cluster-specific state stores and provider endpoints. Never reuse a trade ledger across fee owners or clusters; persisted cursors contain an identity guard.

| Setting | Default / purpose |
| --- | --- |
| `FUNDED_LIVE_DATA` | Enabled unless `false` |
| `FUNDED_LIVE_ACCOUNT_WS_URL` | Private provider WebSocket endpoint. Keep credentials server-side. Direct RPC deployments can derive the WebSocket URL from HTTP; gateway deployments require an explicit account-capable endpoint. The gateway's signature-only WebSocket is insufficient. |
| `FUNDED_LIVE_ACCOUNT_SUBSCRIPTIONS` | Optional JSON array of `{address,mint}` overrides; automatic discovery is added to these |
| `FUNDED_LIVE_ACCOUNT_RPC_URL` | Optional HTTP identity endpoint paired with the WebSocket provider; otherwise derive it by replacing `ws` with `http`. Both HTTP providers must match the deployment genesis before subscriptions start. |
| `FUNDED_LIVE_ACCOUNT_RPC_URL_FILE` | Read-only provider RPC secret. Derives the private WebSocket endpoint and verifies its paired HTTP identity; avoids copying credentials into Compose environment values. |
| `FUNDED_LIVE_MAX_SUBSCRIPTIONS` | `512`, bounded to `1..2048`; provision provider subscription capacity before increasing |
| `FUNDED_LIVE_RECONCILE_MS` | `30000`, minimum `1000`; set according to the RPC budget |
| `FUNDED_RPC_READ_RPS` | Existing explicit provider budget; do not raise without provisioned capacity |
| `FUNDED_RPC_MAX_CONCURRENT` | Existing concurrency override, bounded to `1..16` |
| `FUNDED_RPC_MAX_SLOT_LAG` | `32` slots tolerated by rotating providers at the same commitment |
| `FUNDED_RPC_FALLBACK_URL` | Optional independently operated fallback for deployments that do not use the rotating pool; the existing conservative fallback budget still applies |

Without an account-capable WebSocket endpoint, the account feed runs in HTTP reconciliation mode. This repairs and shares display state but cannot provide event-driven latency. Set and validate the private WebSocket endpoint on both deployments to enable that path. No provider credentials are shipped in client bundles or status responses.

The rotating pool verifies each endpoint's genesis hash before account reads or writes. Context slots establish a high-water mark per commitment; lagging responses and responses below a requested minimum slot are skipped. Identity checks and ordinary calls share a paced pool queue. Existing conservative read/write replay policies remain in force.

## Trade completeness

Signature discovery persists pending transactions and a resumable page cursor before fetching transaction details. Null responses and fetch failures remain pending across restart. Valid non-trades are classified and removed. The completed cursor advances only after the scan reaches its boundary and every discovered signature has been classified. A bounded cycle handles 5 pages and 1,000 transaction fetches; later cycles resume the backlog. The display ledger retains its existing 72-hour trade window.

Mainnet ranking checks for new work on a ten-second schedule, catches up pending work more frequently, and responds to live hints. Rankings still expose `stale`, `catchingUp`, and `pendingSignatures`; an incomplete backlog is never reported as complete history. Public board reads return persisted results while indexing runs.

## Freshness and health

`GET /api/live/status` includes account-feed mode, tracked count, notification and reconciliation timestamps, failures, dropped-account count, cache bounds, and event-to-push latency histograms. It also reports source age for snapshots carrying an observation timestamp. `x-live-checked-at` describes cache refresh time, not chain observation time.

Source-bearing snapshots include `freshness.cluster`, `sourceSlot`, `commitment`, `observedAt` and `indexedAt` where known. HTTP responses also expose `x-live-source-slot` and `x-live-commitment`; WebSocket frames carry the same provenance. Missing provenance stays unknown. `eventToPush` measures server receipt/invalidation to socket enqueue, while the benchmark measures receipt to a local browser client receiving the frame.

Watch reconciliation failures, no recent successful repair, dropped-account count, pending signatures, slot lag and p95/p99 delivery latency. An idle account can legitimately produce no notifications; use repair success as well as notification age to assess health. Reconciliation proves present account state, not complete historical transaction delivery.

## Measurement and Yellowstone decision

Run `node scripts/benchmark-onchain-feed.mjs tmp/onchain-feed-benchmark.json`. It drives synthetic provider notifications through the real account feed, HTTP refresh and browser WebSocket path for both cluster identities. The initial local run on 2026-12-12 measured Devnet p95 **268 ms** and Mainnet-mode p95 **257 ms**, with 12 updates per network. These numbers exclude real provider transit, chain finality and production load. They do not establish deployed performance or a production percentile from 12 samples.

The final run after review measured Devnet p95 **291 ms** and Mainnet-mode p95 **275 ms** under concurrent local test load. The current 250 ms coalescer accounts for most local delivery time. Keep this WebSocket pipeline as the default and compare real provider lag, bandwidth and total cost before replacing ingestion with Yellowstone. Yellowstone supports filtered account/transaction streaming and partial account payloads, but replay availability is provider-specific. Its current Node client also includes native platform dependencies; the upstream platform list does not include this Windows workstation. No Yellowstone service has been purchased, enabled, or claimed to have been benchmarked against a live provider.

To evaluate Yellowstone on a supported Linux deployment, use the same tracked account set and finalized commitment, measure provider-event timestamps separately from browser-delivery time, test disconnects and overlapping replay, preserve per-account write ordering/deduplication, and reconcile over the same HTTP path. Require a supported provider endpoint and replay window before selecting it. Account snapshots alone cannot replace the durable signature/transaction index.

Sources: [Solana provider operations](https://solana.com/developers/docs/rpc/providers), [batched account reads](https://solana.com/developers/docs/rpc/http/getmultipleaccounts), [Yellowstone filters](https://github.com/rpcpool/yellowstone-grpc), [Node client and platform support](https://github.com/rpcpool/yellowstone-grpc/blob/master/yellowstone-grpc-client-nodejs/package.json).
