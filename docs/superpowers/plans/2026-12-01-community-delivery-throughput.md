# Bounded community delivery throughput implementation plan

> **For agentic workers:** REQUIRED SUB-SKILL: Use superpowers:subagent-driven-development or superpowers:executing-plans. Follow fail-first tests and independent review.

**Goal:** Complete genuine 26-recipient automatic delivery within the existing
300-second Devnet window without weakening financial proof or reserves.

**Evidence:** The AMGDP retest prepared in 69.469s versus the earlier 307.640s.
It opened after another 47.535s, then signed only 16 recipient transactions
before expiry. Observed per-leaf quoting and send/proof work totals about
10–12s, with additional page-boundary opening reconciliation. All deadlines
and exact fees remained intact; the attempt did not pass full acceptance.

**Architecture:** Keep individual immutable payment journals and on-chain
once-per-recipient PDAs. Process at most four independent fresh leaves at once
inside the existing eight-leaf page. Drain all started work before releasing
the single-flight worker or applying retries; preserve recovery-leaf priority.
Wake a started delivery scheduler promptly when an unopened live manifest
appears, respecting shared RPC cooldowns. Preserve the existing global RPC
start/concurrency/block/send pacing. Add durable pending-debit reservations
so concurrent quotes cannot breach the payer's protected 3 SOL floor.

**Tech Stack:** Existing Node services, atomic stores and node:test.

## Constraints and review focus

- funded.vip Devnet only; program bytes, fees, RICH identity and Mainnet unchanged.
- Every individual payment remains journaled before broadcast; an uncertain
  outcome can only reuse its exact signature/bytes until definitively unlandable.
- Only transaction-specific finalized proof marks a journal finalized. Neither
  submitted signatures nor aggregate balances count as paid recipients.
- Keep the eight-leaf page cap, at most four fresh payments in flight, deadline
  checks before signature/broadcast, exact recipient/amount/manifest bindings,
  full snapshot and archived evidence checks and existing 256-slot bound.
- Pending reservation quotes must be bounded and atomic. Reserve >/= 3 SOL
  after current fee/rent and all other unresolved journal liabilities. Retired
  unlanded attempts and finalized outcomes release reservation; unknown outcomes
  retain it. Handle older journals lacking a quote conservatively, without
  discarding their existing signatures or rewriting intent hashes.
- An RPC outage stops new work; all already-started tasks drain before another
  pass may start. Prompt delivery wakeups cannot override shared backoff.

## Tasks

- [x] Fail-first tests for two-leaf overlap, eight-leaf cap, exact recovery
  priority, full drain after one transport failure, no concurrent ticks, expiry
  crossing and no premature paid/finalized declaration.
- [x] Fail-first tests for atomic pending-reservation accounting, near-floor
  concurrent requests, durable unknown replay, finalized/expired release and
  conservative legacy handling.
- [x] Fail-first tests for prompt delivery wake after preparation or an observed
  unopened manifest, one timer only and concurrent cooldown precedence.
- [x] Implement the smallest changes, run focused and complete security checks;
  independently review financial effects before deploying a pinned Devnet image.
- [ ] Run a genuine fresh migration/full-recipient test with existing QA wallets,
  current fee policy, protected deployment window and full finalized PDA sums.

Implementation verification before release: 117 focused community checks and
347 security cases (324 required) passed. Independent review found no financial
code regression. Real finalized proof slots are now included in opening and
payment proofs; older fixtures were corrected and missing/unsafe-slot cases
reject explicitly. The existing before-broadcast balance check is retained.

Pending-liability metadata persists in the existing `communityExecutions`
bucket. Its revision and finalized-slot watermark prevent a released liability
from admitting a quote against an older RPC balance. Unknown signatures keep
their exact bytes and reservation. Current Devnet legacy open rent (three
512-byte bounds) is 4,944,000 lamports; pay rent is 2,214,500. Both fit the
10,000,000-rent plus 100,000-fee conservative legacy liability cap. These
figures were verified through the current live RPC rather than an old rent formula.


## Four-consumer follow-up after the J4 retest

The two-consumer J4 run finished only 18/26 recipients within its unchanged
300-second deadline. Cached journal evidence showed approximately 6.416 seconds
from recipient journal creation to signing and 6.857 seconds from signing to
full proof, plus fresh pre-journal recipient checks. Its first eight payments
occupied 72.758 seconds and the next page began after a 13.337-second gap.
These figures describe the saved run; they do not establish a per-RPC trace.

The smallest follow-up raises fresh application consumers from two to four.
The existing eight-attempt page, awaited recovery priority, complete drain on
failure, one running tick, expiry guards and full payment proofs remain intact.
RPC pacing, before-broadcast balance/context checks and all reservation logic
remain unchanged. No fresh evidence cache is introduced.

- [x] Fail-first four-overlap, four-task drain, recovery, eight-cap, expiry and
  timer tests reproduce the old two-consumer limit before the runtime change.
- [x] Four concurrent reservation contenders admit exactly one, three or four
  transactions when the available protected budget covers that many.
- [x] Focused throughput and reservation verification: 19 tests passed.
- [ ] Root review, complete security inventory, pinned deployment and a new
  genuine migration/full-recipient acceptance run.
