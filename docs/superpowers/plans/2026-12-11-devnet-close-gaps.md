# Devnet remaining fixes and verification

> **For agentic workers:** Use systematic debugging, test-driven development and verification-before-completion. Parallel owners have disjoint files; root owns integration, commits and remote changes.

**Goal:** Fix reproducible Devnet defects, verify the available flows, deploy exact reviewed source to funded.vip, and identify remaining owner actions.

**Architecture:** Retain the deployed program, financial originals, journals, eligibility evidence, deadlines and spending limits. Distinguish local fixture coverage, read-only live observations and finalized financial acceptance.

**Tech Stack:** Existing Node/Solana application, PostgreSQL, Docker Compose and Playwright.

**Spec:** User request following the December 10–11 remaining-acceptance inventory: fix everything possible on Devnet, verify flows, deploy, keep Mainnet untouched; explicitly split work among subagents.

## Constraints and rulings

- Mainnet: no configuration, deployment, signature or financial mutation. Root captures and compares all seven physical container identities.
- Root alone performs remote mutations, deployment and commits. Agents may run bounded read-only remote diagnostics; never run a local authority-bearing Devnet API alongside funded.vip.
- Preserve closed/incomplete QA cases, expired migration windows and original archives. No invented history, eligibility, legacy conversion or automatic payment replacement.
- Keep existing spending/resource limits, release gates and signer permissions. Closed funded lifecycle authority is not renewed by this maintenance request.
- Owner identity, wallet approvals and email OTP remain actual owner journeys; no impersonation.
- Ruling: user authorized Devnet maintenance/deployment and parallel work. Existing implementation and policy provide the design; no new feature/policy decision or intermediate approval menu is required.
- Ruling: work on a dedicated codex branch in the supplied checkout to retain existing private fixture/deployment tooling; preserve unrelated .codegraph files and other sessions' changes.

## Tasks

- [x] Reward/claim owner: reproduce Daily cutoff/history/rank and standalone claim gaps using existing focused tests; fix real defects with failing regressions; document precise local/live scope.
- [x] Recovery owner: inspect selected-source/history/archive recovery tooling, reproduce independently fixable defects without relaxing admission bounds; add meaningful regressions and preserve all original evidence.
- [x] Diagnostics owner: capture live Devnet/public readiness, service health and unchanged Mainnet identities; inspect owner X fee/Quick Buy/admin accessibility without signing or deployment; report evidence and executable verification commands.
- [x] Root: review changes, close integration defects, run focused and required source/security/root/build/browser checks, and obtain independent code review.
- [ ] Root: commit exact source, build using the current running Devnet Compose ancestry, activate only Devnet application/workers/tunnel, and verify runtime source/build identity plus unchanged Mainnet containers.
- [ ] Root: publish dated evidence and remaining owner/engineering prerequisites; never mark a fixture or historical finalized-original replay as new live acceptance.

## Review focus

- Mainnet and default-OFF boundaries remain identical.
- Timeout/crash handling retains uncertain originals and never silently starts replacement payments.
- Daily cutoff/claim behavior preserves actual economics and distinguishes unavailable evidence from zero.
- Offline archive readers refuse incomplete/tampered originals and do not qualify closed incomplete runs.
- Deployment retains journal/archive/secret mounts and the latest running Compose tip.
