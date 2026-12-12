# Live feed latency and stability — 12 December 2026

Three confirmed reliability and measurement faults were repaired on the live deployments. Devnet's Cloudflare tunnel now has an independent connection to the existing egress network, so app restarts cannot strand it in an obsolete network namespace. Both RPC gateways now try the next paced read provider after an explicit minimum-slot rejection, retaining the requested slot and existing transaction replay policy. Cached snapshots replayed to new socket clients no longer count as new event-delivery timing samples. [Detailed evidence](evidence/onchain-feed-latency-stability-2026-12-12.json).

| Network | Delivered Clock samples | Receipt to local browser p95 | Public WebSocket RTT p95 | Public on-chain HTTP p95 |
| --- | ---: | ---: | ---: | ---: |
| Devnet | 148 | 300 ms | 385 ms | 786 ms |
| Mainnet | 192 | 253 ms | 235 ms | 361 ms |

The first latency column measures first provider receipt for each delivered finalized Clock slot through the deployed ingestion/coalescing/hub code to a local browser WebSocket client in an isolated read-only process inside the actual app. It excludes production token decoding/route RPC costs, public transit and chain-finality time. The other columns use the real public sites from the Bangkok workstation. Coalesced intermediate slots are counted separately and are not claimed as packet loss.

Both active 75-second probes completed with zero repair failures, zero slot regressions and continued browser delivery after two forced upstream disconnects. Recovery took 1344–1656 ms. Mainnet's gateway actually skipped stale responses during this test. Before the fix its active probe recorded six repair failures, and a separate diagnostic captured the explicit JSON-RPC minimum-context-slot error. The slot floor was retained throughout.

The repaired tunnel passed a disposable-container restart test: both setups worked initially; after restarting the disposable HTTP app the shared namespace failed and the independent network remained reachable. Live app containers were not restarted for this test or gateway rollout.

Both sites passed a five-minute stable public observation, a further three-minute observation after the gateway rollout, and a two-minute observation after the app telemetry correction, with zero HTTP errors, unexpected socket closes, first-snapshot timeouts, slot regressions or new reconciliation failures. Every planned public reconnect received a finalized snapshot. Devnet's earlier two repair failures remain in the retained evidence; in-memory counters reset naturally when the app was replaced. Six live Devnet desktop/mobile navigation and recovery checks passed. The initial interrupted measurements are distinguished from these completed windows.

A historical Mainnet eventToPush maximum of 17.148 seconds included potentially inflated cached replay ages. A real HTTP/WebSocket regression test reproduced the counter increasing for a cached replay without any new event, then verified that the correction excludes it while retaining fresh-event measurements. The raw historical statistic is preserved as invalid for inferring production delivery latency. This instrumentation fix does not itself demonstrate faster delivery.

All **1,472 root tests**, **41 focused on-chain/RPC tests**, and **16 RPC financial guard tests** passed, with no failures or skips. Source syntax and size checks passed. A read-only review found no blocking correctness or replay concern. All 20 shipped gateway source files matched the committed inputs, and a network-disabled, read-only module import passed.

## Deployment and followup

Gateway revision: `cf81c439e8e1fe17082bdbd98d3d2a192a0c3ab0`.

Gateway image on both networks: `sha256:0f2cab3f12f1d1c25ff499292c809334aae3c4d1ce27a9b0a2b959665fc36604`.

The gateway rollout replaced only the two gateway containers. The tunnel was separately recreated for its network repair. The app images were subsequently replaced to deploy the timing correction: Devnet `a65624a94da14f778d571b0c611520fc863d7108`, Mainnet `6b613b7c1be353dc0edb7a7a16d6292cb1bc0855`. All 2,915 Devnet and 2,899 Mainnet source files matched the built images, and the actual image transport/provider regression tests passed. The gateway rollout verified unchanged app instances; the later app rollout verified retained gateways/workers, runtime environment, credential/data mounts and financial policies. The independent tunnel remained attached through the real app replacements.

The first Devnet telemetry rollout automatically rolled back when an order-sensitive mount-array check rejected it. Retry preparation proved identical configured bindings, and destination-keyed comparison verified every actual binding field was unchanged; only Docker's reported order differed. The successful app rollout records retain that proof. This did not weaken any credential or data binding check.

The current app-labeled candidate and rollback configurations, source proofs and activation evidence are under `/opt/richpad/onchain-feed-stability-20261212`. Earlier gateway/tunnel evidence and private backups remain under `/opt/richpad/onchain-feed-20261212`. Current Devnet candidate and rollback configurations retain independent tunnel networking and the repaired gateway. A future release must run fresh preflight against the current app and gateway configurations before preparing. Reading the historical `compose.before.json` directly would lose these followups.

The full primary-token topic check also recorded Devnet 404 responses for overview, trades, holders and candles; its finalized onchain feed returned 200. Mainnet returned 200 for all seven topics, with the initial candle snapshot taking about 5.9 seconds. These coverage/initial-history observations were not counted as lost on-chain notifications. This short investigation does not establish a long-term uptime SLA or production latency percentile across all tokens and loads.
