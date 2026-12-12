# Mainnet non-program application release plan

> **For agentic workers:** REQUIRED SUB-SKILL: Use superpowers:executing-plans to implement this plan task-by-task.

**Goal:** Deploy committed `main` application code for owner testing of existing Mainnet listing, boost, trade, Quick Buy and referral flows.

**Architecture:** Build exact Git revision `f6579150ddf3be38512eabe1fac67288f5959305` with the retained Mainnet public identity and build settings. Use the existing non-program deployment path; preserve all runtime settings, secrets, mounts, dependencies and program gates. Update only app and RPC gateway after backup and isolated acceptance checks, under a release lock with automatic rollback.

**Tech Stack:** Existing Node 24 application, Docker Compose, PostgreSQL and Playwright; existing release host and Mainnet RPC gateway.

- [x] Capture the fresh live revision, exact Compose chain, public policy/build identity, container identities and a private resolved configuration; confirm the rollback image exists.
- [x] Verify exact committed source in an isolated workspace; run root and Mainnet non-program/referral/trade regressions, mandatory hosted CI, source/build checks and independent compatibility review.
- [x] Stage exact Git blobs and build an immutable candidate using retained public build arguments. Verify image/runtime/frontend identity without live credentials or writable live mounts.
- [x] Test the candidate's Mainnet configuration against an isolated restored database, with financial submission blocked. Validate schema compatibility and restore evidence.
- [x] Review structural Compose changes: only app/gateway image and build IDs; no economic, custody, program, worker or dependency changes.
- [x] Under the existing lock, recheck predecessor identities, take a fresh backup and switch app/gateway with no dependency recreation/pull/build. Roll back to the retained predecessor on failed health/public acceptance.
- [x] Verify live HTTPS identity and policy plus desktop/mobile public flows. Record owner-only financial acceptance limits, exact evidence and rollback instructions; merge the evidence and clean this release workspace.

No owner transaction or program deployment, initialization or activation is part of this release. Active on-chain-feed and draft connected-wallet-X work are excluded.

Ruling: the existing `node:24-bookworm-slim` Docker base advances the Node runtime from 24.23.0 to 24.24.0. Record and verify that executable/version metadata explicitly; all service environment overrides and economic settings remain unchanged except build ID. This remains within the supported Node 24 engine range.

Ruling: Windows `git archive` applied CRLF conversion. Reconstruct a file only when LF conversion yields its exact committed Git blob hash; reject every other mismatch. Verify all 2,974 source blobs before building.
