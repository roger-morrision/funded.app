# Remaining Devnet fixes and release

> **For agentic workers:** Use executing-plans for implementation and dispatching-parallel-agents for independent problem domains. Review before release.

**Goal:** Fix independently actionable Devnet defects, verify actual financial and browser flows, deploy Devnet only, and identify genuine owner prerequisites.

**Architecture:** Preserve the existing program, economic policy, original transaction identities and durable archives. Diagnose settlement status rather than weakening proof requirements. Use existing bounded QA tooling for crash/migration acceptance and retain honest distinctions between historical proof, fresh execution and owner authentication.

**Tech stack:** Node 24, existing Solana Devnet program, PostgreSQL, Playwright, Docker Compose.

**Spec:** The user's instruction in this chat: fix remaining issues possible on Devnet, verify flows and deploy, keep Mainnet untouched, list owner steps. Baseline d73921a1 on codex/devnet-acceptance-gaps; previous inventory and devnet-followup-2026-12-09.json.

## Constraints

- Never deploy, modify, sign or spend on Mainnet. Retain before/after Mainnet container identities and public release identity.
- Preserve concurrent changes; use the existing dedicated task branch. No new worktree or branch switch is necessary for this continuation.
- No owner impersonation or owner private-key loading. X OAuth, owner wallet approvals and email codes are owner actions.
- Journal original signed wires before transport; reconcile uncertain sends without replacement payment.
- Do not raise financial budgets or protocol limits to bypass acceptance.
- Follow existing genuine QA budget/stage gates. Preserve historical archives; do not reconstruct missing raw evidence from current state.
- Keep UI design and CSS budget unchanged unless a reproduced UI defect requires an owning correction.

## Tasks

- [x] Dependency advisory: reproduce production npm audit; update direct and transitive ws to patched compatible versions only; verify dependency tree, audit and affected WebSocket tests.
- [x] Settlement status: reproduce cold-cache timeout/progress behavior; add failing behavioral regressions; fix scheduling/checkpoint behavior without changing finality/custody proofs; verify cold and warm live status.
- [x] Existing acceptance tools: inspect actual buyback pending-attempt crash and fresh archived-migration readiness. Fix tool defects with red/green regressions. Run bounded genuine Devnet acceptance when budget, readiness and archived inputs support it; record external prerequisites otherwise.
- [x] Scale and worker coverage: inspect the existing 1,001-holder and operational recovery acceptance, complete independently safe measurements and coverage without raising the cap or inventing a new protocol.
- [x] Run current focused/full source, security, integration, browser, build and CSS checks from exact source. Obtain independent review and fix actionable findings.
- [x] Commit and publish the scoped Devnet release branch when supported; deploy the exact reviewed source to funded.vip only with current Compose ancestry, archives and journals retained.
- [x] Verify public identity, strict financial evidence and service health; verify Mainnet container/release identities unchanged; record precise evidence and remaining owner actions.

## Progress ledger

- Ruling: the user explicitly authorizes implementation, Devnet QA and deployment; no intermediate plan approval is required. No new feature design or policy change is authorized by this maintenance scope.
- CCE and review-graph tools remain unavailable. Use bounded repository searches and targeted reads; recheck CLI availability before completion.
- Dependency advisory reproduced, then direct ws 8.23.1 and transitive ws 7.5.14 installed; fresh audit reports zero vulnerabilities. Clean installation exposed two browser tests importing undeclared esbuild; pinned dev dependency 0.28.2 restores both (11 focused cases pass).
- Settlement sparse-caller starvation reproduced RED, fixed by Devnet-only productive bounded continuation, GREEN 30 focused cases. Independent review reports no unresolved findings; Mainnet never opts in. Six new cases are explicitly required in the security inventory.
- Owner supplied 5 SOL, independently verified finalized signature 5BPVEZhBGwNHbuKmuZ6viaMT1S5dmZakuFxBBPhG176Lvy3DZPSjLPTE9W5qbUHHb58i81LxA9CzNbcHxTb5KXx8 at slot 531112868. Fixed an unnecessarily exact 2-SOL QA deposit gate: accept >=2 SOL while requiring the exact real signed transfer/credit and retaining the 1.2-SOL lifecycle ceiling. Seven manifest cases and 23 fresh-lifecycle cases pass.
- Current source: 983/983 root tests; 933/933 security cases, all 889 required; integration 180 passed with one nonrequired platform skip, all 176 required passed. Required captured-market and exact-ELF fixtures supplied by the existing private fixture environment; missing artifacts were not substituted or skipped for admission. Build, syntax and source/CSS budgets pass. Final exact-source export and deployment verification follow.
- Initial live smoke: 75 passed, six prerequisite skips, one mobile Airdrops heading timeout. Repeated investigation found slow semantic route readiness with correct rendered controls and no errors; a focused test synchronization correction awaits final verification. No production UI changed.
- All three Devnet Node runtimes carry old ws. Rebuild app and gateway from reviewed source. Price signer receives a dependency-only derivative of its current immutable image, preserving signer source/configuration/journals; the tracked Docker recipe copies only the two patched ws packages and corresponding lock metadata. Reviewer caught and corrected ARG scope before build.
- Mainnet baseline captured: seven richpad containers with exact IDs, start times and images. No Mainnet mutation performed.
- Deployed ec76db5c app/gateway plus the dependency-only price-signer overlay; all three actual runtime ws versions are patched. Source digest comparison confirms 2,269 price-signer baseline files unchanged beyond dependencies/package metadata and excluded mutable/build directories. Public strict audit completed 39/39.
- A concurrent session deployed 1a585203, retaining this release atop the actual Phantom bounded ComputeBudget/ATA-rent fix. Preserved the newer release and explicitly reviewed the handoff; all affected QA/buyback/trade/collection/settlement code is unchanged. Root independently reviewed 57 exact-revision claim cases. Merged its exact tree into this branch; all 1,010 root and 964 security cases (920 required) pass. Full current-release public smoke: 76 passed, six expected prerequisite skips, zero failures, revision stable before/after.
- Actual QA: exactly one 0.1-SOL buy, exact-position sale, two collections/settlements and empty-token-account rent return verified against finalized receipts. Funder ends at 6,528,520,573 lamports; purchased tokens zero and ATA closed. Both separate bounded crash holds were released; both probes stopped before accepted-send. Subsequent normal 14,815-lamport buybacks burned 555 base units each and are not crash acceptance. No more trades or holds remain.
- The genuine 5-SOL deposit resolves the funding prerequisite. The original unfunded/unsigned fresh-migration proposal remains preserved. Genuine memo capture/replay measured 1.432s, and persistent archive fsync/rename/readback capability passed; no current active unpaid drop exists to supply the required delivery-throughput benchmark. No fake archive, stale measurement, relaxed 300s window or unapproved positive acceptance is substituted.
- A second status defect was reproduced after the current ledger grew to 41 collections: full-state reads plus projection exceed the public 250ms response budget, hiding an already verified 41/41 result from sparse callers. New Devnet-only atomic three-bucket read preserves identical frozen input hashes. Actual Linux narrow method measured 24-74ms versus 106-147ms full reads. Six behavioral cases failed before/finally pass with existing progress/verifier cases (57 focused checks). Independent review found no unresolved findings. Final source checks and status-only rollout follow; Mainnet and old-store paths retain full reads.
- Final release efc913f6 is deployed from `/opt/funded-vip-devnet/efc913f6-remaining-status/compose.json`; app image `sha256:620bfdd57117c36ecfafefe7e4239807dba3b09bad5c25f7c232788e8dbebb1b`. Gateway/price-signer dependency images remain unchanged. Exact source passed 1,016 root tests, 970 security cases (all 926 required), syntax on 1,728 files, source size on 2,023 maintained files, build and unchanged CSS budgets. Ordinary single public requests verified 41/41 at 08:54:29 UTC and again after TTL refresh at 08:57:37 UTC. Final deployed public pages: 38/38 desktop/mobile, no failures or skips, revision stable. All eight monitored services healthy, tunnel running, no pauses/restarts; seven Mainnet IDs/start times/images unchanged. Public Mainnet build/configuration also matches the original baseline.
- Ruling: preserve the published task branch; the user already selected Devnet deployment and Mainnet isolation. No Mainnet merge/deployment or additional permission menu is needed. Final evidence is in `docs/evidence/devnet-maintenance-release-2026-12-09.json` and the separate financial follow-up. Task checkboxes describe completed scoped work, not acceptance of the explicitly unverified crash/migration/scale scenarios. Those gaps and four genuine owner interactions remain clearly listed.
