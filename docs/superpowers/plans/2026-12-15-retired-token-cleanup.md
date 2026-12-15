# Retired Token Cleanup Implementation Plan

> **For agentic workers:** REQUIRED SUB-SKILL: Use superpowers:subagent-driven-development or superpowers:executing-plans to implement this plan task-by-task. Steps use checkbox (`- [x]`) syntax for tracking.

**Goal:** Prevent deleted Devnet tokens and older first-party launch records from returning through display/cache/history paths, while preserving current assets and financial originals.

**Architecture:** Reuse the existing network-scoped deleted-mint policy at cache and route boundaries. Require current scope for first-party launch projections. Keep data maintenance distinct from source verification and preserve current fail-closed financial admission.

**Tech Stack:** Existing JavaScript modules, Node 24 node:test, PostgreSQL repositories, Vite; no new dependencies.

**Spec:** ../specs/2026-12-15-retired-token-cleanup.md

## Global Constraints

- Use the existing exclusion inventory, scoped to Devnet.
- Preserve current V3 records, legitimate Mainnet/external tokens, immutable original receipts and private archives.
- No signing, sending, burning, policy-limit changes, deletion of private custody journals or activation of financial roles.
- Maintain the explicit unit/integration/browser/source partition and full CI gate.

## Review Focus

- Cached rows and provider responses must not restore excluded mints.
- The same address on Mainnet must remain unaffected.
- Filtering must precede pagination/counting where the repository owns those operations.
- Paid standalone listings and paired-token discovery must continue working.
- Readiness reports must distinguish local passing tests from genuine live acceptance.

### Task 1: Token cache and direct market/history boundaries

**Files:** server/token-cache.mjs, server/routes/token-market.mjs, server/wallet-trades.mjs, server/routes/wallet-holdings.mjs, its constructor in server/routes/mainnet-market.mjs, server/page-delivery.mjs, server/public-discovery.mjs and their existing behavioral tests.

**Interfaces:** Reuse isDeletedDevnetMint(mint,cluster). Preserve existing public cache/route interfaces and ordinary token response shapes; refuse excluded direct requests before market/RPC callbacks.

- [x] Reproduce the excluded-mint cache/provider leak using existing fixtures.
- [x] Filter cache write/read/list and direct market/history/holdings boundaries; preserve other networks and ordinary mints.
- [x] Run focused tests; report exact added case names for root inventory reconciliation.

### Task 2: Registry, directory and featured projections

**Files:** server/routes/discovery.mjs, server/postgres/discovery.mjs, server/routes/directory.mjs, server/creator-directory.mjs, src/features/home/featured-data.js, src/app/controllers/following.js and tests/retired-token-discovery.test.mjs.

**Interfaces:** Preserve registry/page result shapes and repository parameters. Select current V3 first-party launches and apply permanent Devnet exclusions across their related display records; retain standalone listings/paired entries.

- [x] Reproduce mixed current/old/deleted mint projections in existing fixtures.
- [x] Correct filtering and pagination/count semantics without changing transaction execution or historical originals.
- [x] Run focused tests and report exact case names; preserve UI styles and layout.

### Task 3: Integrate, verify and record remaining blockers

**Files:** config/security-tests.json, config/security-test-layers.json if needed, docs/retired-token-cleanup-status-2026-12-15.md and a compact evidence JSON.

**Interfaces:** Root owns manifests, final verification and Git. A separate read-only readiness audit identifies actual remaining engineering vs external acceptance requirements from current source/evidence.

- [x] Reconcile actual retained/new cases and keep every canonical file assigned once.
- [x] Obtain independent review, run affected tests, complete security gate, source checks, CSS budget and production builds.
- [x] Record live read-only counts and remaining input/deployment requirements without certifying unknown orphan cache identities.
- [x] Commit and fast-forward local main under the owner's standing integration instruction; retain all prior archives/worktrees.
