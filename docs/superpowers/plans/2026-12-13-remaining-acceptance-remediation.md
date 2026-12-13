# Remaining acceptance remediation implementation plan

> **For agentic workers:** Use systematic debugging and test-driven development for changes; perform an independent final review.

**Goal:** Fix reproducible defects behind the remaining Devnet/Mainnet inventory and produce current evidence for the gates that can actually be verified.

**Architecture:** Preserve immutable financial originals, current financial limits and disabled Mainnet program activation. Trace configuration reporting, feed coverage, shutdown, history admission and deployment-budget tooling independently. Distinguish source corrections and local verification from owner-signed live financial acceptance.

**Tech stack:** Existing Node 24 ES modules, node:test, Solana read-only RPC and existing deployment tooling.

**Spec:** User's “Fix all” instruction applied to the preceding inventory and `docs/devnet-mainnet-remaining-acceptance-2026-12-10.md`.

## Global constraints

- Preserve the accepted 15 SOL Mainnet ceiling and 3 SOL operating reserve; do not silently substitute an old fixture quote.
- Do not replace signed originals, reopen closed workloads, manufacture migration history/holders, or represent fixtures as live receipts.
- Owner wallet/cold signatures and exact deployment approval remain external prerequisites; prepare concrete inputs before requesting approval.
- Use the current running configuration for any deployment; no deployment is implied by a source test.

## Review focus

- Network-mismatched, unhydrated and arbitrary RPC references must not be marked configured or verified.
- Unknown setup/canary/fee amounts must remain unknown rather than becoming zero.
- Historical output must not be overwritten by a new quote.
- Drain failure must preserve financial uncertainty; platform test limitations must stay explicit.
- Missing source history must not be admitted by raising bounds or accepting synthetic evidence.

## Tasks

1. **Readiness inventory** — Trace `production-readiness.js` through the actual environment loader; demonstrate false-negative network/provider reporting with failing tests; correct inventory without changing `ready:false` or activation.
2. **Budget preparation** — Replace `scripts/quote-mainnet-contract-budget.mjs`'s obsolete fixture/default historical output with exact candidate/ELF validation and an explicit new output. Test candidate mismatch, wrong network, unknown funding items, current ceiling/reserve and no-overwrite behavior. Reuse existing candidate-observation/funding helpers.
3. **Feed and shutdown** — Reproduce coverage and shutdown findings with focused tests. Fix only demonstrated source failures; record token-coverage and platform/native-evidence limits separately.
4. **History and Mainnet support** — Inspect adapters and support inventory; fix demonstrable bounded adapter omissions where authentic fixtures exist. Keep missing originals and unimplemented financial paths gated.
5. **Current evidence and handoff** — Run source checks and appropriate root/security tests, refresh safe public observations where accessible, and update the remaining ledger with corrected release identities, exact fixes, evidence and concrete owner prerequisites.
6. **Final review** — Independent review of changed code and its tests; resolve important findings, then record actual validation and unresolved external gates without claiming full acceptance.

## Progress

- Branch: `codex/remaining-acceptance-remediation-20261213`; original source `06332faf`.
- CodeGraph and CCE commands are unavailable; focused repository search is the fallback.
- Initial focused baseline: seven shutdown/Mainnet-signing tests passed.
- Readiness, feed/shutdown and history/support investigations are independent and assigned disjoint scopes.
- Tasks 1 and 2: source corrections and red/green regressions complete; exact-candidate public quote captured, incomplete with zero payer balance.
- Tasks 3 and 4: investigations complete; capability inventory corrected. External-market coverage is intentionally Mainnet-only. History admission and production financial shutdown proof remain open.
- Tasks 5 and 6: 1,582 root cases, 1,651 security cases (all 1,567 required), 39 integrated cases, syntax/size/CSS checks and production build passed. Independent review found no actionable issue.
- The initial SSH/public outage is resolved after the owner's 07:10 UTC VPS reboot. Root recovered Devnet's DB/cache address conflicts with six explicit private-network reservations while retaining existing containers, volumes, images and nonnetwork bindings; replaced a 429-limited independent price RPC only after exact-image genesis/program validation; and verified key-only SSH access before/after reload with password and keyboard-interactive login disabled. Evidence is linked in the [remediation record](../../remaining-acceptance-remediation-2026-12-13.md).
- All nine Devnet services and eight configured health checks were healthy at 08:58 UTC. The remaining agency/app build mismatch was corrected at 09:07:01 UTC using the existing app image after exact-image offline tests and graceful predecessor exit. Other eight Devnet and seven Mainnet identities/bindings remained unchanged. Public GETs at 09:10:03 UTC found both sites healthy and Devnet V3 launch readiness true; Mainnet readiness remains false.
- Three local reporting/budget source fixes are still undeployed. Isolated runtime-reporting candidates `7b455e5c` and `6eb28e99` retain the actual Devnet `66e26574…` and Mainnet `bc62a2bd…` app parents respectively. Each has five scoped files (two runtime modules, two tests, a baseline-preserving security entry). Twelve focused cases passed; candidate full checks and CI are still in progress. Recovery must not be described as deploying those fixes.
- Eight isolated Linux Node 24.22.3 API/shutdown cases passed with no network, read-only source and scratch storage; production financial drain remains unverified. The pure reservation helper passed 11 reviewed fixture tests and remains unwired to the historical activation helper, which does not support the current Compose layout. Every future candidate and rollback builder must retain validated live explicit reservations.
- Genuine owner, cohort/history, accepted-send recovery, custody/guardian and all 14 selected Mainnet financial gates remain open. The 06:36 quote remains incomplete with zero payer balance, six unknown budgets, the accepted 15 SOL ceiling and protected 3 SOL reserve. Historical consumed/closed acceptance cases stay closed.
- Parallel investigations and routine commands are owner-authorized. The app UI already shows Full access; the managed runner's permission profile was not changed. No permission-state change is claimed by this work.
- Public deployed browser checks passed 24/24: 16 live anonymous desktop/mobile page checks and eight simulated-failure checks using deployed assets, with zero failures/skips/flakes. Fresh public GETs confirmed the 09:10 operational/V3 result; no wallet or financial journey was exercised. [Browser evidence](../../evidence/devnet-mainnet-public-browser-remediation-2026-12-13.json).
