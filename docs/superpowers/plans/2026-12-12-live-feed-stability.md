# Live Feed Stability Implementation Plan

> **For agentic workers:** REQUIRED SUB-SKILL: Use superpowers:executing-plans to implement this plan task-by-task. Steps use checkbox (`- [ ]`) syntax for tracking.

**Goal:** Repair confirmed tunnel and stale-provider failures and verify live latency on both clusters.

**Architecture:** Independent Devnet tunnel networking; bounded read-only RPC provider rotation after explicit minimum-slot rejection. Existing account and financial verification boundaries remain intact.

**Tech Stack:** Node 24, existing Solana web3 SDK and ws, Docker Compose.

**Spec:** `docs/superpowers/specs/2026-12-12-live-feed-stability-design.md`.

## Global Constraints

- Retain finalized commitment and every requested minimum context slot.
- Preserve RPC budgets, provider secrets and financial runtime policies.
- Exclude unrelated edits from the original checkout.

## Review Focus

- A current next endpoint must serve a read rejected as too new by the first.
- Exhaustion must retain an error, never accept older state.
- Transaction methods and unrelated RPC errors must retain their prior replay behavior.
- Future deployment preparation must preserve independent tunnel networking.
- Delivery measurements must require real frames after reconnect and distinguish coalescing from loss.

## Task 1: Tunnel repair and evidence

- [x] Reproduce old namespace mismatch and restore independent tunnel egress.
- [x] Verify independent recovery using disposable internal-network HTTP containers.
- [x] Update app-labeled candidate and rollback configs; retain private backups and hashes.

## Task 2: Explicit stale-provider rejection

**Files:** `server/rpc-rotation.mjs`, `tests/onchain-provider-health.test.mjs`.

- [x] Add tests for `getMultipleAccounts` error `-32016` followed by a current provider, all-provider rejection, and no new transaction/unrelated-error replay.
- [x] Run tests and observe the intended failures.
- [x] Cool and skip only explicit stale-slot errors on read-only calls, using the existing candidate list and queue.
- [x] Run focused provider/gateway tests and source checks, then commit only this worktree's task changes.

## Task 3: Deploy and verify

- [x] Build a gateway image from exact committed inputs and verify shipped source hashes.
- [x] Replace only gateways under release locks, preserving app IDs/start times and runtime settings.
- [x] Repeat active finalized Clock repair, delivery and two reconnects per network.
- [x] Repeat public HTTP/WebSocket observation, validate no unexpected closes, failures or slot regression, and record limitations.
- [x] Complete review and save deployment evidence/runbook.

## Execution ledger

- Existing worktree branch starts at `6ebcba95202fb235b843955d1277a710e0d8aa02`; original dirty checkout retained.
- Tunnel repair applied at 03:13:27 UTC; authoritative and rollback files updated at 03:18:23 UTC.
- First real Clock diagnostic reproduced explicit minimum-slot rejection on Mainnet; ordinary tracked tokens were quiet, so active Clock traffic is required to exercise repair freshness.
- Initial public measurements included Docker daemon/gateway/app lifecycle changes. A later five-minute stable window had zero public errors or unexpected closes on either site. These lifecycle changes are retained in the evidence, not silently discarded.
- Regression tests failed first on current-provider fallback and bounded exhaustion, then all six passed. Full root suite1,471, focused37, RPC financial guards16, syntax1,962 and source budgets2,265 all passed. Review found no blocking correctness or replay concern.
- Gateway revision `cf81c439e8e1fe17082bdbd98d3d2a192a0c3ab0` deployed to both networks, verifying all20 shipped source hashes and preserving app IDs/start times, other services, credentials and runtime settings.
- Post-deployment active75-second probes delivered149/190 unique current snapshots, p95 first-receipt latency285/253ms, zero repair failures or slot regressions, and delivery after two reconnects each. Mainnet actually skipped two stale-provider responses. Intentional coalescing is recorded separately.
- Both sites then completed a further three-minute public observation with zero HTTP errors, unexpected closes, first-snapshot timeouts or new repair failures. Devnet's historic two repair failures remain visible.
- CCE indexing was attempted but the executable is unavailable in this environment; no savings estimate is claimed.
- Followup timing investigation reproduced cached snapshot replay increasing eventToPush without any new event. RED transport test failed on count2 versus1; the three-line replay guard passed transport/hub review and all41 affected tests. Full root suite reran at1,472/1,472.
- Both final app images were rebuilt and verified (Devnet2,915 files, Mainnet2,899). An order-sensitive mount check first triggered Devnet rollback; retry compared every mount field by destination and confirmed identical bindings despite array ordering. Final app revisions are a65624a9 Devnet and6b613b7c Mainnet. Gateways/workers and financial runtime policy were retained; the independent tunnel remained reachable through real app replacements.
