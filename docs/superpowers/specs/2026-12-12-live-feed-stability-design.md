# Live feed stability repair

The user requested live latency/stability checks on Devnet and Mainnet and repairs for confirmed problems. Retain the existing finalized display pipeline, RPC pacing, financial policies and provider credentials.

Live investigation reproduced two failures. Devnet's tunnel remained in the old network namespace after an app restart; an independent attachment to its existing egress network fixes this. Apply that attachment to both authoritative and rollback runtime configurations, retaining immutable-image and credential equivalence evidence. Disposable HTTP containers must reproduce the shared-namespace failure and prove independent recovery without restarting the financial app.

A real finalized Mainnet Clock probe also reproduced HTTP JSON-RPC error `-32016` (minimum context slot not reached). The rotating pool already skips stale successful responses, but returns this explicit stale-provider error without trying the next candidate. For read-only calls, count it as a stale response, cool that endpoint and continue through the existing bounded, paced candidate list. Preserve the requested minimum slot. Preserve the original rejection when no candidate is current. Do not extend transaction replay.

Measure first and last provider arrival per delivered slot, count intentional coalescing separately, require delivery after each isolated reconnect, and reject missing public first snapshots. Public transport RTT and isolated provider-receipt-to-local-browser delivery are separate measurements. Neither establishes chain-finality latency.

Followup investigation reproduced eventToPush counter inflation from cached snapshots immediately replayed to reconnecting clients. Exclude only those replay sends from new timing observations; preserve real event-triggered refresh measurements. The transport integration test must first reproduce the counter increase, then verify one real event still counts and replay does not. This corrects metric meaning and is not itself a delivery-speed improvement.

Deploy only the tested gateway image on both networks. Keep app instances, tunnel fix, provider inputs, pacing and all other runtime policies intact. Repeat the active Clock repair/reconnect probe and public HTTP/WebSocket observation; retain sanitized evidence.

The later timing correction requires app replacements. Build each from its current network-specific source baseline, preserve the independent tunnel and repaired gateway, verify every shipped source file and all credential/data bindings, and exercise the actual app's finalized upstream delivery before accepting it. Preserve the initial gateway-only verification separately from the later app rollout.
