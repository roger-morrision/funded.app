# Live Feed Speed Implementation Plan

> **For agentic workers:** REQUIRED SUB-SKILL: Use superpowers:executing-plans to implement this plan task-by-task.

**Goal:** Reduce avoidable live-display delay while preserving bounded work and deploy to both clusters.

**Architecture:** Separate fast price hints from regular hints; pace dirty price refreshes; reserve existing token capacity.

**Tech Stack:** Existing Node24, Solana SDK, ws and Docker deployments.

**Spec:** `docs/superpowers/specs/2026-12-12-live-feed-speed-design.md`.

## Constraints and review focus

- Preserve finalized state and financial/provider policies.
- Total hub concurrency remains8 by default; one-slot overrides remain one slot.
- Avoid duplicate timer/queued work, preserve latest dirty state, cancel delayed work at stop/prune.
- Compare matched samples and distinguish Clock processing from public RTT and finality.

## Execution ledger

- [x] Verify clean existing isolated worktree at1e028191 and healthy deployed a65624a9/6b613b7c apps.
- [x] Start fresh paired live baseline measurements.
- [ ] Add failing scheduler/lane/pacing regression tests.
- [ ] Implement `server/live/hints.mjs`, integrate in `install.mjs`, and bound/reserve onchain refreshes in `hub.mjs`.
- [ ] Verify focused, burst/slow-reader and full root suites; measure candidate vs baseline.
- [ ] Review, commit exact changes, build network-specific images and verify every shipped file.
- [ ] Deploy under release locks; repeat real delivery, reconnect, public and RPC health checks.
- [ ] Save measured results, scope limitations and rollback record.
