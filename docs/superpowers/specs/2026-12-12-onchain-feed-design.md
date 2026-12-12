# On-chain feed reliability and latency

Approved by the user's “Do all” following the code review and recommendations.

Keep one ingestion/recovery implementation for devnet and mainnet, with cluster identity on subscriptions, state and metrics. Preserve finalized financial readers. Improve the current WebSocket pipeline first; evaluate optional Yellowstone through a configurable adapter without purchasing infrastructure or inventing credentials.

## Approach

Persist signature discovery, resumable pagination and failed transaction fetches before advancing a completed trade cursor. Preserve invalidations arriving during refresh. Discover subscriptions from verified registry entries and active token demand, keeping explicit subscriptions as overrides. Retain finalized account payloads in a bounded shared display store, reconcile over batched HTTP, and expose provenance separately from cache refresh times. Reconnects trigger reconciliation; periodic reconciliation also repairs silent notification loss. Provider budgets and failover remain bounded and cluster checked.

Alternatives: shorter polling alone increases upstream work; replacing the whole pipeline with gRPC adds infrastructure before measuring the existing path. Use the existing WebSocket hub and gateway, add optional streaming ingestion only where configured, and benchmark event-to-browser latency independently of finality.

## Acceptance

- Fetch failures, process restarts and more than 1,000 new signatures do not skip trades.
- An update during an in-flight refresh causes a follow-up refresh.
- Subscriptions follow verified launches and active demand; removal and shutdown release resources.
- HTTP reconciliation and stream updates reject cross-cluster and regressing slots and retain source provenance.
- Snapshot transport exposes source freshness without turning display state into payment proof.
- Tests cover both cluster identities, reconnect/reconciliation, duplicate updates and resource bounds.
- Report measured local latency and deployment/provider limitations honestly.
