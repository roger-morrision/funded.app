# Faster bounded live feed

The user requested faster live delivery on Devnet and Mainnet, retaining stability and deploying the result. Current live apps contain the previous slot-repair, independent-tunnel and metric-replay corrections.

Shorten the initial coalescing delay for `/api/tokens/:mint/onchain` from250ms to50ms. Keep history/analytics hints at250ms. Enforce a250ms minimum between event-driven refresh starts for each on-chain topic, including dirty followups after an in-flight refresh. Keep only one pending refresh per topic, retaining the latest state.

Use one shared four-slot token pool: history can occupy at most three slots, while price reads borrow otherwise idle capacity up to four. When history is queued and has no active read, give it the next available slot so continuous price traffic cannot starve it. Global topics retain four slots: total hub concurrency remains eight. An explicit one-slot token configuration uses FIFO over the shared slot. Preserve HTTP repair, finalized commitment, minimum slots, provenance, provider pacing, backoff and financial policies.

Tests must prove price reads proceed while history is blocked, aggregate capacity stays bounded, rapid invalidations wait for the start floor and read the latest state, and shutdown cancels delayed work. Measure the same real finalized Clock path before/after, and a paced synthetic stream where old/new perform the same number of reads. Observe public reconnects and gateway queues. Deploy only if faster with no measured stability regression.

Use the current network-specific deployed source baselines, exact source/image verification, existing release locks and rollback configurations. Keep the fixed gateway and independent tunnel intact. No provider capacity or request budget increase.
