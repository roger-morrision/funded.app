# Funded V3-only Migration Implementation Plan

> **For agentic workers:** REQUIRED SUB-SKILL: Use superpowers:subagent-driven-development or superpowers:executing-plans to implement this plan task-by-task. Steps use checkbox (`- [x]`) syntax for tracking.

**Goal:** Remove old Funded V2 product source and move actual consumers to canonical current V3.

**Architecture:** Delete dead legacy paths; migrate live readers/builders to V3 proof and account identity. Preserve existing V3 ABI and financial originals, with generic unavailable tombstones for retired endpoints.

**Tech Stack:** Existing Node, Solana/Pump SDK, Anchor/Rust, isolated native QA and immutable source evidence.

**Spec:** ../specs/2026-12-15-funded-v3-only.md

## Global constraints

- No live transaction, key access, provider action, deployment or remote push.
- No financial history/archives/worktree deletion or automatic V2-to-V3 state relabeling.
- External Pump/provider API versions and current independent schema versions retain real names.
- Preserve V3 PDA/layout/ABI/economics/caps and unchanged numeric error slots.
- Root serializes Git, manifests, source census classification and final integration.

## Review focus

- Old rows cannot become V3 accounting or authority by changing a version string.
- Canonical V3 address, policy and collection proofs remain required.
- Unknown allocations and receipts remain unavailable rather than zero/success.
- Removed V2 instructions cannot touch historical PDAs through authority rotation.
- Inactive compatibility and historical archives do not remain executable product backdoors.

### Task 1: V3-only client router contract

Files: fee-router.js, mint-router-launch.js, focused client tests; coordinate server/mint-router-payout.mjs and obsolete provisioning CLI with Root.
- [x] Add behavioral V3 positive/canonical-PDA and old/unknown scope refusal regressions; observe failures.
- [x] Remove old router/layout/ledger exports after consumers are removed; preserve current global header and V3 launch planner.
- [x] Run policy/planner/packet/review tests; report exact interface changes.

### Task 2: Current accounting projections

Files: server/coin-fee-overview.mjs, server/reward-experience.mjs, server/reward-paid-totals.mjs, server/fee-payout-stats.mjs, server/v3-public-metrics.mjs, server/product-insights.mjs, focused tests.
- [x] Prove canonical V3 amount/allocation behavior, old-scope exclusion and unknown allocation handling.
- [x] Delete unused legacy modules; extract live community holder helper without old payout accounting.
- [x] Filter live financial projections by canonical V3 proof rather than old flags; test meaningful failures before fixes.

### Task 3: V3-only contract source and build profiles

Files: contracts/funded-fee-router program source/tests, Anchor.toml; Root owns workflow changes.
- [x] Regress current V3 authority handoff and refusal of legacy remaining accounts.
- [x] Remove legacy initialization/settlement/claim/repair/wrapped-SOL handlers and layouts; preserve exact V3 layout and current global header.
- [x] Require explicit V3 network feature, migrate build/tests to supported profiles and qualify available native/VM/artifact build tools.

### Task 4: Legacy service/history and operational consumers

Files: server/mint-router-payout.mjs and its consumers; old history/receipt projection; retired/provisioning/header CLI and references; exact ownership assigned before edits.
- [x] Trace maintained imports and product dispatch, then remove obsolete operations and migrate actual callers to available V3 paths.
- [x] Keep immutable historical records/read evidence distinct from executable old payment logic.
- [x] Test current V3 positive and old-source refusal plus retained originals; no writer scripts executed.

### Task 5: Reference closure, review and integration

Files: config inventories/census, scripts migration guard if useful, current status and evidence.
- [x] Audit all maintained old product signatures, imports and exports; record third-party/current-schema/history exceptions.
- [x] Update exact required test inventory and source/context fingerprints only after reviewing actual changes.
- [x] Independently review tasks and whole branch; fix concrete findings.
- [x] Freeze raw Git source, run meaningful focused/full security/native/build/contract checks, record actual results and artifact limits.
- [ ] Commit reviewed code and merge locally to main under standing authorization; preserve worktrees/archives; no push/deploy.


Final qualification: 2,380/2,380 security cases (2,297 required across 371 files), 98/98 isolated native cases (92 required), and 6/6 API entrypoint cases passed. Exact-source contract VM suites passed 35 Devnet and 52 Mainnet-fixture cases; nine external snapshot replays remain unrun. Full source details and diagnostic boundaries are in [the evidence](../../evidence/funded-v3-only-migration-2026-12-15.json). The remaining integration checkbox is completed by the delivery commit and local fast-forward merge recorded in Git and the private execution ledger.
