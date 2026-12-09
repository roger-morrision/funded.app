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
- [x] Recheck live Devnet prerequisites and owner flow accessibility without signing. Run only justified bounded acceptance; retain honest unavailable/partial states otherwise.
- [x] Run focused tests, required source/security/build checks, independent review, exact-source deployment and postdeployment health/status checks. Preserve gateway/price-signer images if unchanged.
- [x] Publish final evidence with corrected local/live coverage and exact remaining owner/engineering prerequisites.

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
- Deployed exact reviewed source `45adbf0ac4be07d9bf7661650bf8ce59b9f020be` from `/opt/funded-vip-devnet/45adbf0a-final-flow-recovery/compose.json`, app image `sha256:88b0fa6477df3c431e1a76ca37a27aa3b24b28144a74dbd3b938df28003012f3`. Verified all 2,641 committed source blobs before building; canonical blob export corrected Windows archive line-ending expansion before activation. Gateway/price-signer and all other Compose settings preserved.
- Final exact-source checks: 1,026 root tests; 994 security cases, all 950 required; 180 production integration cases, all 176 required with one nonrequired Windows skip; syntax on 1,734 JS files; source-size budgets on 2,029 maintained files; production build and unchanged CSS budgets. Independent reviews clean after the observed persistence and refresh defects were corrected.
- Live checks: 38/38 public desktop/mobile pages with no failures/skips/flaky cases; corrected X fee wording served. All eight health-checked services healthy and tunnel running, zero pauses/restarts. Collector initial 60-mint scan took about 212 seconds; a second ready tick and final health were observed. First cold public verification window was not fresh; subsequent ordinary requests and TTL refresh verified 41/41. No proof deadline or financial guard was relaxed.
- Mainnet: seven original IDs/start times/images and public build/configuration remain unchanged. Owner creator and X payouts are independently finalized; Quick Buy and bounded admin withdrawal still require actual owner actions. Genuine buyback accepted-send crash, full archived migration and production-scale/failure-matrix acceptance remain explicitly unverified. No new QA buys, holds or financial submissions were made in this continuation.
- Final report: `docs/evidence/devnet-final-flow-recovery-2026-12-09.json`. Completed checkboxes represent the authorized scoped repairs/investigation, not fabricated acceptance of the remaining scenarios. Preserve the published task branch; documentation-only follow-up does not need another deployment.
