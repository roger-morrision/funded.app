# Devnet-first recovery and acceptance implementation plan

> **For agentic workers:** Use systematic debugging and test-driven development. Independent original-retention/source review may run separately from the root's read-only live inventory. No implementer may unpause, signal, restart or discard the historical process.

**Goal:** Make Devnet operational and verify its financial flows before treating any Mainnet deployment as ready.
**Architecture:** Preserve the paused historical stack and its PG/FILE originals while fixing demonstrated current-source archive/recovery gaps. Keep the standalone recovery HTTP service explicit. A new process cannot certify old actors; prepare the authentic recovery boundary before any replacement.
**Tech stack:** Existing Node24, PostgreSQL, FILE journals, bounded read-only RPC and exact-source deployment tooling.
**Spec:** User steering on 14 December: “Make sure everything are fixed on devnet first and ready to deploy to main net”; preceding “Fix all” and remaining-acceptance inventory still apply.

## Constraints

- Devnet first; no Mainnet deployment, activation, funding or new financial source work while Devnet acceptance is open.
- Preserve old container identities, explicit private reservations, originals and uncertainty. No unpause/force/kill/latch reset/original deletion is admitted by a source fix.
- Keep real owner, native receipt, cohort/history and custody requirements. Neither synthetic tests nor unavailable-feature gates count as a completed payout flow.
- Existing Mainnet library commit `559b6e26` remains isolated and undeployed; its final stable security run passed 1,888/1,888 (all 1,805 required), 37 native PG cases and both build profiles.

## Current established facts

- Root pinned-key SSH observation at **01:19:48 UTC** and follow-up **01:20:14 UTC**: old Devnet app, agency worker, fee collector, buyback worker, gateway and price signer are **paused**. DB/cache and tunnel remain running; a distinct `funded-devnet-financial-recovery-hold` container serves public HTTP.
- Old app container `57c344df…8a1a`, image `5fb5b506…edc129`, retains PID8/start ticks864231, plus PID1 and bridge processes4644/4650. Source lacks the new lifecycle module. No executive operation was run inside the paused services; host proc metadata was used.
- Root **01:22:12 UTC** read-only census: reward FILE16,570,588bytes, SHA256 `2fe31f01731dfa22c68967c2f105eb1e3a368b6dd4289ed668063952e7c2cd6c`, 7,761schedule rows. Repeatable-read, read-only PG census returned1,884state-entity rows. Shape/field presence is not proof of native finality, liabilities, complete originals or atomic PG/FILE coverage.
- Historical and current source audit demonstrates developer-release wire deletion/automatic replacement and unarchived paired-claim send paths. These require bounded corrections; the paired path additionally lacks a complete durable journal/transaction-local native proof design.

## Tasks

1. **Runtime and archive investigation:** Preserve whitelisted current identities and pause flags, process/start ticks, original-source hashes, FILE hashes and bounded PG census. Locate existing recovery artifacts without reading keys or emitting raw originals/credentials.
2. **Developer release originals:** Reproduce deletion/replacement, retain original wire and lifetime through finalization/failure/expiry, keep unknown/legacy attempts reconciliation-only, preserve daily accounting and public projection boundaries. Run existing worker/lifecycle/journal tests plus new regressions.
3. **Paired claims:** Refuse demonstrably unarchived signer/send paths before financial capability access. Record the unsupported execution accurately. Specify the missing owned durable journal, CAS/transport reservation and native transaction-local recovery proof; do not claim the flow completed merely because it now refuses unsafe execution.
4. **Independent verification:** Review the new Devnet diff and native/portable tests; preserve all prior required cases, run the full security suite after source changes and appropriate production/source checks.
5. **Retirement/release packet:** Assemble genuine old-job/original evidence and a reviewed recovery policy addressing missing historical wires, detached actors and uncertain sends. Prepare exact immutable Devnet candidate/rollback, configurations, backups and reservation proofs. No old-process action follows automatically from this plan.
6. **Live acceptance after operational recovery:** Complete the actual owner X/new-wallet/admin negative journeys, current-policy ordinary-day rewards, genuine community/scale/history evidence, curve/AMM accepted-send recovery, financial restore/rotation/host/endurance cases. Keep closed and consumed cases closed. Only then reassess Mainnet deployment readiness.

## Execution ledger

- User steering acknowledged; Mainnet work frozen at the tested library source.
- Read-only SSH and live census complete. Initial docker-exec probe correctly refused paused container; safe host-proc replacement verified original PID8. No paused service was unpaused or mutated.
- Devnet source implementer owns developer journal/paired safety changes and focused regressions. Root owns live inventory, security registration, verification, retirement packet and integration. Current overall acceptance remains incomplete.
