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

- [ ] Add tests for `getMultipleAccounts` error `-32016` followed by a current provider, all-provider rejection, and no new transaction/unrelated-error replay.
- [ ] Run tests and observe the intended failures.
- [ ] Cool and skip only explicit stale-slot errors on read-only calls, using the existing candidate list and queue.
- [ ] Run focused provider/gateway tests and source checks, then commit only this worktree's task changes.

## Task 3: Deploy and verify

- [ ] Build a gateway image from exact committed inputs and verify shipped source hashes.
- [ ] Replace only gateways under release locks, preserving app IDs/start times and runtime settings.
- [ ] Repeat active finalized Clock repair, delivery and two reconnects per network.
- [ ] Repeat public HTTP/WebSocket observation, validate no unexpected closes, failures or slot regression, and record limitations.
- [ ] Complete review and save deployment evidence/runbook.

## Execution ledger

- Existing worktree branch starts at `6ebcba95202fb235b843955d1277a710e0d8aa02`; original dirty checkout retained.
- Tunnel repair applied at 03:13:27 UTC; authoritative and rollback files updated at 03:18:23 UTC.
- First real Clock diagnostic reproduced explicit minimum-slot rejection on Mainnet; ordinary tracked tokens were quiet, so active Clock traffic is required to exercise repair freshness.
- Initial public measurements included Docker daemon/gateway/app lifecycle changes. A later five-minute stable window had zero public errors or unexpected closes on either site. These lifecycle changes are retained in the evidence, not silently discarded.
