# Devnet acceptance verification implementation plan

> **For agentic workers:** Use systematic debugging, test-driven development and verification-before-completion. Root integrates and performs remote operations; independent agents investigate reward and recovery evidence.

**Goal:** Fix reproducible remaining Devnet defects, verify every safely executable outstanding check, preserve Mainnet as read-only, and identify exact owner actions.

**Architecture:** Preserve original financial journals, signed messages, eligibility, policy, limits and closed cases. Use an isolated committed checkout because other chats are changing the shared checkout. Separate local regressions, live public reads, historical receipt verification and new financial acceptance.

**Tech stack:** Existing Node application, Solana verification, PostgreSQL, Docker and Playwright.

**Spec:** User request in this chat following the December 11 acceptance inventory.

## Constraints and rulings

- Mainnet: GET/inspection only; no signing, configuration, deployment or service mutations.
- Preserve the 17 completed Daily payouts, consumed migration lifecycle, incomplete scale run and expired owner approval; no replay, replacement or invented entitlement.
- Existing financial limits, source admission, row/proof deadlines and default-OFF QA gates remain unchanged.
- Owner identity, email OTP and physical wallet approvals remain owner journeys.
- Ruling: the user explicitly requests execution; existing policy and the acceptance ledger supply the design. Use current tooling and repair demonstrated defects without an intermediate design approval loop.
- Ruling: native isolated worktree protects active claim-status and purchase-call work. Do not deploy an older checkout over a newer release; inspect live identities before any approved Devnet deployment.
- Agents investigate independent reward/recovery gaps; root owns integration, commits and remote mutation.
- Ruling: live startup and recurring collector failures reproduced a completed-only heartbeat expiring during a valid 62-candidate serial scan. Repair operational progress reporting with atomic, build/PID/Devnet-bound records; preserve last completed result, all failures, the unchanged age limit and financial request ordering. An advancing-work health record is not a completed financial cycle or spending authority.

## Review focus

- Nested signed funding originals must not disappear from source/pending classification.
- Missing historical evidence must remain unavailable and never become a zero or a passing acceptance case.
- Live observations must be bounded, read-only and bound to their observed deployment.
- Financial failure/restart checks must preserve exact original identity and never initiate replacement payments.
- Existing active changes, resource caps and Mainnet identities must remain intact.

## Tasks

- [x] Capture current Devnet/Mainnet physical identities and public Devnet build/readiness; inspect other active work without changing it.
- [x] Recovery: reproduce any source/history/archive classification defect; add a failing regression before minimal implementation, then run affected tests. If none, retain exact evidence prerequisites.
- [x] Rewards: run focused current-policy/claim regressions and safe available GET-only observers; qualify historical/native evidence only with complete originals and proof.
- [ ] Collector: reproduce bounded valid scan exceeding completed-only heartbeat lifetime; add explicit advancing-work records without masking stalls/errors, raising limits, changing cadence or modifying financial behavior; verify local failures/passes and settled live scan health.
- [ ] Root: run complete root/security/source/build checks and deployed public smoke; diagnose failures rather than lowering expectations.
- [ ] Independently review final changes and all financial/read-only boundaries. Deploy only a coherent reviewed exact source if changes require it and do not overwrite other ongoing work.
- [ ] Record dated results, unchanged Mainnet identity comparison, unresolved engineering gates and actionable owner steps.
