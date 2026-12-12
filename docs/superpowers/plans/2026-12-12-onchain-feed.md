# On-chain Feed Implementation Plan

> **For agentic workers:** Use superpowers:executing-plans to implement this plan task-by-task.

**Goal:** Deliver faster, complete and observable on-chain display feeds on devnet and mainnet.

**Architecture:** Extend the current ledger, subscription feed, shared snapshot hub and provider gateway. Keep financial verification separate from provisional/display state.

**Tech Stack:** Node.js ESM, existing Solana web3.js, ws, node:test.

**Spec:** docs/superpowers/specs/2026-12-12-onchain-feed-design.md

## Global Constraints

- Preserve finalized financial readers and existing provider rate budgets.
- Scope caches, cursors and subscriptions to cluster identity.
- No provider purchase, production deployment or credential changes.
- Work in the current checkout on improve/onchain-feed (branch metadata required sandbox approval).

## Review Focus

- Restart after discovery but before transaction fetch: retry pending signatures.
- Long backlogs: persist pagination without moving past unclassified signatures.
- Event during refresh: retain dirty state and provenance for a subsequent read.
- Silent disconnect or node lag: reconcile accounts and reject slot regressions.
- High token demand or slow browsers: bound memory, subscriptions and queues.

## Tasks

### 1. Durable trade indexing
- [x] Add regression tests for failed/null fetch retry, restart and pagination.
- [x] Persist pending signatures and scan progress; checkpoint only completed ranges.
- [x] Run ledger and existing feed tests.

### 2. Refresh reliability and provenance
- [x] Test invalidations during refresh and source freshness propagation.
- [x] Preserve dirty generations; include provenance in HTTP and WebSocket snapshots.
- [x] Run hub and feed tests.

### 3. Automatic subscriptions and shared account state
- [x] Test dynamic discovery, slot ordering, batched repair and cleanup for both networks.
- [x] Add bounded account state and subscription management; wire verified registry and active demand.
- [x] Use finalized payloads for supported shared display reads.
- [x] Run subscription, token market and listener tests.

### 4. Provider health, optional streaming and measurement
- [x] Test endpoint freshness and cluster checks.
- [x] Integrate provider configuration/health with existing budget and failover mechanisms.
- [x] Add event-to-browser benchmark and operating documentation.
- [x] Run focused suites, source/build checks, broad unit suites; attempt CCE refresh (CLI unavailable).
- [x] Independent final review and regression fixes; report measured results and remaining infrastructure requirements.

## Execution record

- First regression run reproduced failed-fetch cursor loss, the 1,000-signature gap, dropped refresh hints, and absent provenance.
- 51 focused tests passed after implementation; an initial broad root suite passed 1,455 tests.
- Initial local synthetic event-to-browser p95: 268 ms Devnet, 257 ms Mainnet mode; excludes real chain/provider latency.
- Build, source size and CSS budgets passed. CCE is not available on PATH; index refresh could not run.
- Ruling: Work in the existing checkout on a feature branch — avoids moving the user's workspace; changes remain uncommitted and reviewable.
- Ruling: Retain the existing WebSocket/HTTP pipeline and document Yellowstone evaluation instead of adding a native streaming dependency — local delivery meets the proposed goal and no supported live provider endpoint is configured; live gRPC comparison remains infrastructure-dependent.
- Ruling: HTTP-only deployments retain repair mode until an account-capable private WebSocket is configured — maintains backward compatibility; their latency remains bounded by reconciliation rather than incoming events.
- Final review fixes: keep discovering new signatures while older fetches remain pending; separate provider high-water marks by actual commitment configuration; validate the WebSocket provider's HTTP peer identity; pace primary configuration and ledger reads; learn paired-pool/vault subscriptions from verified snapshots; keep indexed external liquidity outside the direct-price renderer. Each reproduced failure has a focused regression.
- Also preserve new demand arriving during reconciliation, reject old HTTP results arriving after newer streamed data, and retain incomplete transaction metadata for retry.
- Browser checks: 32 navigation/startup cases and 2 streamed token cases passed; token cases checked computed metric roles and overflow at 320, 390, 900 and 1280 px.
- Public security fixture requirements were located and verified; the formerly blocked production-conversion file passed all 10 tests with loopback permission (other security files: 564 passing tests).
- Final local synthetic event-to-browser p95 under concurrent test load: 291 ms Devnet and 275 ms Mainnet mode; no live-provider or production-finality latency claim.
- Final verification: 1,465 root unit tests passed; 574 security tests passed across the ordinary suite and the 10-case fixture-backed file; 34 desktop/mobile browser cases passed. Production build, syntax (1,960 files), source-size and CSS budgets passed. Changes remain local on improve/onchain-feed; no deployment, purchase, push or merge was performed.
