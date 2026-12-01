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


## Fresh proof and quote waves after the four-consumer retest

Four concurrent leaves still repeated common network work. The next change
uses explicit waves of at most four fresh leaves inside the same eight-slot
page. Each wave verifies one archived immutable record, one atomic finalized
bank with six common accounts and the selected payment PDAs, one fresh program
commitment, and one reserve/opening proof. Claimable fresh leaves share one
fresh blockhash and the 512/92-byte rent reads. A private single-use runner
binds each exact leaf and record; fresh runners never fall back to per-leaf
network proofs. Saved signatures retain their original recovery path.

Each individual message still performs its original genesis, fee, validity,
revision/minContextSlot reservation, before-broadcast balance, signature,
deadline and transaction-specific final proof checks. Common proof and quote
failures drain all started reads, including nested opening-receipt/status RPCs,
before releasing worker ownership. Every subsequent wave reads a new bank and
new setup data; this introduces no persistent fresh-state cache.

Delivery-only scans now skip launches without prepared manifests before any
primary RICH or service lookup. The previous branch already waited for those
launches; the early gate removes repeated irrelevant RPC work between pages.

Verification: 137 focused community tests passed. Exact physical read-count
regressions exercise the actual program/reserve verifiers and automatic-wave
path, including second-wave freshness, mixed claimed recipients, corrupt
common/leaf evidence, single-use binding, recovery, expiry and full drain.
Complete security inventory, independent review, deployment and genuine live
full-recipient acceptance remain separate release gates.


## Narrow fresh-submission follow-up after 24/26 delivery

The 8po wave run reached 24/26 actual finalized recipient PDAs. Its last two
allocations never obtained a journal before expiry; neither deadline nor frozen
manifest was changed. The remaining follow-up reduces duplicate guard RPCs and
moves full proof off only the acknowledged fresh-submission critical path.

Each fresh wave shares only pending genesis and identical blockhash-validity
requests. Successes and failures are evicted on settlement, and every new wave
owns a new scope. Fee, payer balance, account, program and proof reads are not
cached by this wrapper. Individual journals validate each actual guard result.

A journal may defer its immediate proof only when this invocation acquired,
signed and durably saved a new leaf transaction, then received its exact expected
signature from submission. It returns verification-pending, retains raw bytes
and its reservation, and reports no paid/finalized result. Openings, prior
signatures, failed sends and signature mismatches keep immediate reconciliation.
Later full transaction/PDA proof remains mandatory before finalization or budget
release, including after expiry. Both reserve and all deadline checks remain.

While live unsigned allocations remain, fresh waves exclude older signed proof
work after the one awaited original recovery slot. Cursor pages that contain
only signed rows still advance within the eight-slot cap and retry in one
second. Expired passes can reconcile saved signed attempts despite any missed
unsigned leaves.

Verification: 147 focused community tests passed. The real SDK/mock physical
transport regression runs four real journals through an atomic store and valid
signatures: one genesis and one validity RPC, four individual fees, at least
eight balance RPCs, four submissions and zero immediate proof RPCs. It also
checks durable reservations, exact-byte replay, after-expiry full proof, failed
send/mismatch/open/default behavior, reserve/deadline guards and lost ownership.
Complete security, release review and genuine full-recipient acceptance remain
separate root release gates. No chain action is part of these tests.


## Final result

Runtime `ff8bb74d9cda27c5d400038f095d1506040e22ca` passed the genuine 26-recipient
current-policy run. All payments landed at least 62 seconds before the original
300-second cutoff. Exact finalized transaction/PDA proofs and all app journal
proofs reconciled, with zero held reservations. No deadline, fee, RICH identity,
RPC pacing or protected-floor rule changed. Final verification: 147 focused
regressions and 377 security cases (354 required), all passing. Historical
failed attempts remain recorded separately.
