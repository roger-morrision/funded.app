# Remaining Financial Flows Implementation Plan

> **For agentic workers:** Apply systematic debugging and test-driven development. Independent Devnet lifecycle and Mainnet handoff investigations may run in parallel; review the integrated change before completion.

**Goal:** Repair demonstrable remaining engineering blockers and prepare genuine financial acceptance without manufacturing evidence or enabling an unadmitted release.
**Architecture:** Continue from the advertised live source `f1dc7a2a` in an isolated worktree. Preserve original transactions and all release gates. Add durable cumulative signature handoffs and separately admitted single-send transport around the existing owned PostgreSQL originals; review the Devnet lifecycle and recovery boundary independently.
**Tech stack:** Existing Node 24 ES modules, PostgreSQL ledger, Solana SDK and node:test; no new dependency.
**Spec:** The user's 14 December “Fix all” instruction applies to the preceding complete Devnet/Mainnet inventory and `docs/remaining-acceptance-inputs-2026-12-13.md`.

## Global constraints

- Preserve the 15 SOL Mainnet ceiling including the protected 3 SOL reserve, immutable receiving wallets, complete signed originals and closed/consumed cases.
- Do not certify old-process retirement, custody, cohort/history, native receipts or production recovery from synthetic tests or a public build identifier.
- Mainnet default release remains unadmitted; no broad signer enablement, key loading, message renewal or automatic payment replacement.
- The original checkout's three modified files and untracked lifecycle plan remain untouched.

## Review focus

- Concurrent wallet handoffs cannot lose signatures, reuse stale state or substitute another original.
- An uncertain COMMIT/archive acknowledgement cannot authorize a send.
- A durable send reservation permits at most one application invocation, including across restart and lost RPC acknowledgement.
- Expired context, wrong network, changed policy/accounts, signature failure and missing approval refuse before reservation/send.
- Lifecycle tests do not establish historical old-process quiescence; financial admission remains false during recovery hold.

## Tasks

1. **Baseline and Devnet lifecycle:** Run focused lifecycle/recovery/claim tests; trace failures to actual owners, add failing regressions and make bounded corrections. Independently identify authentic recovery/retirement evidence still required. No production signal or financial operation.
2. **Cumulative Mainnet signature handoffs:** Add an owned-PG handoff library using saved proposal identity, optimistic exact handoff hash and monotonic signer contributions. Refuse stale/different/removed/replaced signatures and expired/new handoffs. Prove durable acknowledgement/restart semantics with real isolated PostgreSQL where available. No routes or activation from this library alone.
3. **Mainnet single-send transport:** Add separately gated transport with exact committed review, exact operational approval, fresh original-message checks and archive readback. Reserve once transactionally before a sole raw send with RPC retry disabled; uncertain/crashed reservations become reconciliation-only. Never renew or replace originals. Test concurrent/lost-ACK/default-denial boundaries.
4. **Evidence and acceptance:** Refresh safe public observations, reconcile newer live source with dated handoffs, register meaningful regressions, run focused and required checks, source/build checks, and record actual unresolved owner/provider/history/custody inputs.
5. **Independent final review:** Inspect the complete diff and financial boundaries, resolve important findings, repeat affected checks and report exact scope. Prepare any deployment as a concrete reviewable packet; do not treat tests as activation evidence.

## Execution ledger

- Started from `f1dc7a2aae711a660c7b72b145b3852e5fa6b878` on `codex/remaining-flows-20261214`.
- Fresh public observation 14 December 00:55 UTC: Devnet recovery hold (readiness HTTP 503), Mainnet operational HTTP but selected-program activation/signing/admission false; both advertise the selected base.
- CodeGraph/CCE tools unavailable; isolated worktree has no `.codegraph` index. Use focused repository navigation.
- Design ruling: preserve the established exact-original and unadmitted-release contracts. Missing genuine live acceptance evidence is an external prerequisite, not a reason to weaken admission.
- Task 1 complete as an investigation: 143 Windows and 31 native Linux lifecycle cases passed without reproducing a new defect. The previously absent conversion fixture was located in retained public inputs with all three existing SHA-256 pins; its separate 10 cases now pass. No production retirement is inferred.
- Tasks 2 and 3 source implementation complete: actual PostgreSQL original/handoff/transport suite 37/37, portable launch-focused suite 34/34. Both Important independent-review findings were reproduced RED and corrected GREEN. Final independent library review has no Critical/Important findings. Application route/custody integration remains pending; these libraries are not an activated application.
- Task 4 in progress: full required security run; syntax/source/CSS and both browser profiles passed. Fresh endpoints retain recovery/activation gates. A new read-only exact-ELF quote remains incomplete: payer zero, six missing budgets, accepted ceiling/reserve unchanged.
- Task 5 review complete within the library scope; exact hosted CI, integration/deployment and genuine external acceptance remain unverified. The overall user objective remains incomplete.
