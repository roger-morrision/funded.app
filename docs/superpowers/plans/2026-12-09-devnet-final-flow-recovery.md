# Remaining Devnet Flow Recovery Implementation Plan

> **For agentic workers:** Use the debugging, test-driven development and verification skills. Independent migration/reward investigations may run in parallel; root owns buyback controls, release and live actions.

**Goal:** Fix remaining reproducible Devnet defects, improve genuine recovery coverage, deploy verified fixes, and leave precise external prerequisites where full acceptance cannot run.

**Architecture:** Preserve the existing production journal, original signed wires, finality checks, identity bindings and economic limits. Repair the QA controller at process boundaries and use real child processes with the production reward scheduler/store/chain for local fault coverage. Record local synthetic-bank results separately from genuine Devnet acceptance.

**Tech Stack:** Node, PostgreSQL, Solana Devnet, Docker Compose, existing test fixtures and public evidence.

**Spec:** User's continuation, “fix all,” scoped by the earlier explicit Devnet-only instruction and `docs/evidence/devnet-maintenance-release-2026-12-09.json`.

## Constraints and rulings

- Mainnet remains untouched; compare all seven original container IDs/start times/images before and after.
- Keep the current dedicated branch and preserve the existing release and concurrent Phantom corrections.
- No increased scheduler cap, spending ceiling, five-minute migration window, signer privileges or stale evidence substitutions.
- Physical wallet approvals, X identity and emailed codes require the actual owner. Prepare concrete next steps without impersonation.
- Ruling: existing deployment authorization persists. No additional design/approval menu is needed for these reproduced maintenance defects.
- Ruling: exhausted QA buyback sources cannot be replayed as a new crash. Any new genuine source requires independently justified readiness/costs; no financial action merely to improve a report.

## Tasks

- [x] Reproduce unsupported migration-wave readiness, constrain it to the actual four-recipient production maximum, and run the full fresh-lifecycle focused suite.
- [x] Reproduce probe natural exit at a fault checkpoint, keep the child alive until termination, and cover genuine SIGKILL/new-process recovery for production SOL/USDC reward execution across journal versions and failure boundaries.
- [x] Reproduce buyback controller evidence loss and false kill classification; preserve failure IPC/counters, require observed SIGKILL, terminate timed-out children before reporting, and test actual subprocess boundaries.
- [x] Apply the user's correction that the X claim receiving wallet pays its network fee; verify the existing wallet-paid transaction path and correct all three stale review/dialog/status statements without changing the separate payout scheduler.
- [ ] Recheck live Devnet prerequisites and owner flow accessibility without signing. Run only justified bounded acceptance; retain honest unavailable/partial states otherwise.
- [ ] Run focused tests, required source/security/build checks, independent review, exact-source deployment and postdeployment health/status checks. Preserve gateway/price-signer images if unchanged.
- [ ] Publish final evidence with corrected local/live coverage and exact remaining owner/engineering prerequisites.

## Review focus

- RPC acknowledgement without worker confirmation must retain the exact original wire and require a witnessed forced termination.
- A child-reported error or timeout must retain observed counters, never invent zero signer/broadcast calls.
- A natural child exit must not qualify as a crash even after an IPC checkpoint.
- Restarted production workers must use saved attempts without new signing, quotes, blockhashes or replacement payments.
- Readiness must use supported wave capacity; expired drops and missing archives stay ineligible.

## Progress

- Read-only live discovery at 09:18 UTC: exact release efc913f6 remains active; seven Mainnet containers equal the original baseline; no eligible unspent QA buyback source exists.
- Root and independent review reproduced a shared report-write race between the timeout and in-flight accepted-boundary fsync. Controller settlement now waits for that callback after forced child exit. Ready/go subprocess regressions cover this and witnessed SIGKILL; 13 buyback cases pass.
- Final code checks: 1,022 root cases passed; 990 security cases passed, all 946 required; production integration 180 passed with one nonrequired Windows skip, all 176 required. Syntax checked 1,733 JS files; source budget covers 2,028 maintained files; unchanged CSS budgets and production build pass.
- Owner reports creator claim complete. Independent read-only finalized proof at 09:35 UTC verifies both TEST1 allocations, one actual owner-signed transaction, 2,448,848 gross lamports and 85,000 network-fee lamports. Owner creator-claim step is complete; X/Quick Buy/admin steps remain separate.
- User explicitly corrected X claim network-fee wording. Existing backend wallet-paid funding is unchanged. Three stale statements corrected; 73 existing regressions and two temporary rendered checks passed at 390/1280px, with computed styles, frames, touch target and overflow checked. No CSS changes.
- Migration investigation expanded beyond expired drops to approved QA launches lacking a drop; targeted read-only live inventory is in progress. No fabricated timing, reopened drop, extra hold or financial submission is authorized by that inventory.
- Owner's X claim reported a two-minute browser timeout while the detached server completed it. Independent finalized chain proof verifies five Cpo allocations totaling 424,550 lamports, genuine owner-signed funding and exact payout credit. The funding fee payer is the receiving wallet (85,000 lamports); later automatic payout retains its separate authority fee (5,000 lamports). No replacement was signed or sent.
- Fixed the reproduced contradictory future-step checkmark and failure label on that browser timeout. A typed pending outcome retains the 120-second browser bound and instructs checking the existing payment. Exactly-one-approval/submission regression passes. Also preserved a verified paid receipt when a subsequent list refresh fails. Source checks and combined release verification follow.
- Expanded live migration inventory is stable: 29 explicitly proven QA launches inspected, 24 already have drops, five remaining candidates. None qualifies for the current native-SOL bootstrap: one near-complete curve uses a different quote asset, three exceed the remaining conservative envelope and lack verified frozen policy, and one is already migrated. This is scoped candidate evidence, not a claim about arbitrary public mints.
