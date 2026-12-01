# Community preparation latency implementation plan

> **For agentic workers:** REQUIRED SUB-SKILL: Use superpowers:subagent-driven-development or superpowers:executing-plans. Follow the fail-first test cycle.

**Goal:** Freeze the genuine finalized RICH bank earlier after migration, leaving
time for all recipients inside the existing 300-second Devnet window.

**Architecture:** Keep the current snapshot and financial programs. Screen the
batched canonical-pool candidates before primary-RICH or service work. While
funded unprepared reserves exist, schedule the lightweight preparation scan
after five seconds; otherwise keep the twenty-second idle cadence. Existing
transport cooldowns take precedence. No new concurrent financial workers.

**Tech Stack:** Existing Node services and node:test.

**Evidence:** The 5N6 atomic QA launch migrated at 10:53:00 UTC. Its genuine bank
was 98 slots later, requiring 94 sequential blocks. Existing 2.5-second block
pacing alone costs about 235 seconds; preparation finished at 10:58:07.640,
7.640 seconds after expiry. Both local and actual-container read-only traces
subsequently used the complete indexed bank without fallback, in under two
seconds. A transient earlier fallback is not established by the evidence.

## Constraints

- funded.vip Devnet only; richpad.fun and its seven containers unchanged.
- Keep current program bytes, authority, RICH identity, fee policy and reserves.
- Keep the 256-slot replay bound, every produced block, fixed-supply coverage,
  parent links, frozen manifest, deadline and exact payout checks.
- Preserve eight-recipient delivery pages, pending-receipt priority and backoff.
- No historical manifest rewrite, no fake QA cutoff, no duplicate transaction.

## Tasks

- [ ] Add failing tests showing an unmigrated/unfunded/already-prepared launch
  consumes no primary-RICH/service/migration lookups during preparation.
- [ ] Add failing tests for a funded pending launch's five-second scan cadence,
  twenty-second idle cadence and transport cooldown precedence, including a
  genuine candidate after many unmigrated launches.
- [ ] Apply the smallest runtime change, run focused community regressions,
  add required inventory entries and run the complete security inventory.
- [ ] Independently review and deploy the pinned Devnet image without touching
  program bytes, price-signer journal/caps or Mainnet.
- [ ] Reuse the existing AMGDP atomic QA coin for a genuine migration/full-recipient
  retest. Its QA driver must discover an automatic migration receipt immediately
  and submit preparation without repeating cold startup or confirmed spends.
- [ ] Verify all recipient PDAs and exact amount sum, dust and finality; retain
  the failed 5N6 attempt as historical evidence.
