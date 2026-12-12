# Live on-chain feed deployment — 12 December 2026

Followup: the [live latency and stability repair](onchain-feed-latency-stability-2026-12-12.md) supersedes the tunnel restart guidance and gateway image below. The tunnel now uses its own egress network, and both gateways include bounded fallback after explicit minimum-slot rejections. The original release observations remain recorded here.

The on-chain feed improvements are deployed to [Devnet](https://funded.vip) and [Mainnet](https://richpad.fun). Both app processes use their existing cluster-specific provider secret through a read-only file mount, with `FUNDED_LIVE_DATA=true`. The source pipeline, finalized account reconciliation and public browser WebSocket delivery are active on both networks. [Machine-readable verification](evidence/onchain-feed-deployment-2026-12-12.json).

| Deployment | App revision | Tracked accounts | Finalized public WebSocket snapshot |
| --- | --- | ---: | --- |
| Devnet | `bbc5370320cb480d0d13ed8fbc5906b921378b42` | 450 | Passed |
| Mainnet | `5eb32fa890c76d7b356bf5701fda0d822ee8bfbe` | 58 | Passed |

Mainnet uses the feed release directly over its effective source baseline `f6579150ddf3be38512eabe1fac67288f5959305`. Devnet preserves the newer claim-recovery release `3ce2a0f518b7d7109d651824b057e16d320eef88` and adds the same 37 feed files, with no overlap with that recovery release. The unrelated local worktree edits were excluded.

## Verification

- All 2,915 Devnet and 2,895 Mainnet staged source files matched the files in their respective immutable app images. Each image passed a network-disabled, read-only module import and all **33 focused on-chain tests**, with no failures or skips.
- A read-only finalized Clock subscription using the actual activated app's provider secret and network received two distinct increasing real slots on each cluster. These probes did not publish app invalidations or submit transactions.
- The public `/api/live` endpoint delivered the expected token snapshot with matching cluster, mint and finalized source slot on both sites. Browser build digests matched the prepared releases.
- All **12 selected desktop/mobile smoke cases** passed: Portfolio navigation, usable public routes during an API outage, and recovery from an optional module failure.
- At **10:04:42 Bangkok time**, both feeds had successful reconciliation within 90 seconds and zero reconciliation failures or dropped accounts. Mainnet had received 25 ordinary account notifications. Devnet's tracked accounts had produced no ordinary notifications during this observation; its live upstream path is established separately by the real Clock probe.
- Both RPC gateways had zero upstream failures, rate-limit responses or queue rejections in this observation. Existing pacing and concurrency remained unchanged. These short observations do not establish a production latency percentile.

The six Devnet database/cache/financial-worker containers and all three retained Mainnet infrastructure containers kept their original IDs, images and start times. App and gateway health checks passed with zero restarts at the final capture. Existing financial environment policies and all existing data mounts were retained; Mainnet program or financial acceptance is not established by this feed deployment.

## Devnet restart recovery

The preceding Devnet app reported `DRAIN_UNCONFIRMED` during its configured 120-second stop window. Its shutdown guard was not modified or bypassed, and this deployment does not claim evidence of a clean financial drain. The new gateway was started while app replacement waited.

After app replacement, the existing Cloudflare tunnel was still attached to the removed app's network namespace through `network_mode: service:app`. The public domain briefly returned origin errors and then a Tunnel error. Recreating only the tunnel attached it to the current app. Its immutable image and credential mounts were unchanged. The first public smoke attempt failed during this outage; the final public WebSocket check and six Devnet browser checks passed after the repair.

## Retained deployment and rollback inputs

The server retains `/opt/richpad/onchain-feed-20261212/{devnet,mainnet-beta}/compose.candidate.json` and `compose.rollback.json`, source proofs, images and private deployment logs. These Compose files contain private runtime values and must remain on the server. The rollback files pin the predecessor app and gateway images by immutable ID. No images or data volumes were pruned.

For a subsequent release or rollback, acquire the corresponding existing `release.lock`, verify the current predecessor, update and health-check the RPC gateway first, then replace the app using its configured financial drain policy. On Devnet, recreate the tunnel after replacing the app so its shared network namespace follows the current container. The Devnet `compose.tunnel-rebind.json` pins the unchanged tunnel image and retains its settings. Verify app identity, financial policies, reconciliation and the public WebSocket path after every switch; a local app health check alone does not verify the tunnel.

App images:

- Devnet: `sha256:89e0de449d1763bac7b406a9eb5cae5a51074d1398fec5c2433633059a5a03f7`
- Mainnet: `sha256:31926a790312f8d985d5386d2ff1792c984e6e8bb8b362c17d0047221117c680`
- Shared RPC gateway: `sha256:f7b7bef99f2822092ebba395a767eb8267d9ba704f1d9b49e684047debb29f86`
