# Devnet Live Acceptance Implementation Plan

> **For agentic workers:** Use systematic debugging, test-driven development and verification. Independent buyback, migration and reward acceptance preparation is delegated; root controls live state, financial GO, review and deployment.

**Goal:** Verify genuine Devnet buyback accepted-send crash recovery, archived migration and production-scale recovery, fixing reproduced defects and recording exact acceptance boundaries.

**Architecture:** Preserve original signed wires, production journals, immutable identities, current program bytes, financial caps and finality requirements. Separate genuine new financial execution from restored real-chain recovery and synthetic-bank workload evidence. Never convert an absent benchmark or archive into a successful result.

**Tech Stack:** Existing Node/Solana Devnet program and RPC, PostgreSQL, Docker, Linux production data volume, existing signed originals and QA wallets.

**Spec:** The user's explicit request in this chat, plus the remaining cases in `docs/evidence/devnet-final-flow-recovery-2026-12-09.json`.

## Constraints and review focus

- Mainnet receives no mutation, deployment, transaction, configuration or key action. Compare all seven original IDs/start times/images before and after.
- Keep the dedicated `codex/devnet-acceptance-gaps` branch and preserve the deployed Phantom/X claim corrections.
- Buyback uses one genuine reviewed QA source; 120,000,000-lamport buy cap, 5,000,000 authority cap, 5,000 keeper cap, protected 3 SOL authority floor, and a host watchdog of at most 285 seconds. No duplicate buy or replacement original on uncertainty.
- Fresh migration retains the 1.2 SOL lifecycle envelope, frozen 300-second window, four-recipient waves, actual complete manifests, independent/server raw archives, pending-liability accounting and balance floors.
- The normal fresh readiness gate requires genuine prior timings. A distinct unmeasured bootstrap requires explicit risk acceptance after concrete implementation/review; it is never an automatic fallback or a fabricated measured flag.
- Production holder admission cap remains 1,000. New real funding/recipient provenance requires its own exact review; a synthetic bank workload does not certify live financial throughput.
- Recovery-only container tests receive no signing credentials, cannot send or fetch a signing lifetime, and mutate only new isolated QA subdirectories on the actual Devnet data volume. Retain source originals byte-for-byte.
- Test process kill acknowledgement, closed durable journals, full proof publication, uncertainty, duplicate suppression, current source identity and missing/corrupt archive behavior.

## Tasks

- [ ] **Buyback:** reproduce duplicate preflight/window exhaustion and repair admission timing/diagnostics. Stage fresh public provenance, unsigned quote/simulation and cost guards before the watchdog; deploy reviewed fixes; run one bounded genuine accepted-send crash and original-only timeout/recovery/duplicate proof, then reconcile and clean up.
- [ ] **Migration:** prove current prerequisite state and exact policy/rent/fee constraints. Implement authenticated archive-before-delivery protection and honest aborted cleanup; prepare default-off single-lifecycle bootstrap authorization without changing measured mode. Obtain the concrete risk decision only when reviewable. Execute authorized stages with exact originals and both archives, verifying every leaf before full acceptance.
- [ ] **Scale and recovery:** run admitted 1,000-recipient SOL/USDC default workloads against real scheduler/chain/journal under Linux limits, explicitly retaining synthetic-bank qualification. Audit historical genuine two-leaf originals; conduct actual isolated container SIGKILL/restart on the production filesystem and reconcile original real-chain receipts without new signing/send. Review any additional live 1,000-recipient funding requirement separately.
- [ ] Run focused checks, independent review, required full source/security/build checks, exact-source deployment, public status/service health and Mainnet preservation checks.
- [ ] Publish precise evidence, including any remaining unmet financial-readiness or live-scale requirements, then preserve the published task branch.

## Progress and rulings

- Starting source `9a626b69`; deployed source `45adbf0a`, image `sha256:88b0fa6477df3c431e1a76ca37a27aa3b24b28144a74dbd3b938df28003012f3`.
- Initial read-only audit at 10:27 UTC verifies all seven Mainnet containers unchanged. Both historical SOL/USDC reward plan digests, original signed-wire identities, actual two-leaf members and completed journals match retained evidence. The actual Devnet data volume is `funded_vip_devnet_rewards_20261201`; no original was changed.
- Ruling: exact user authorization covers necessary Devnet fixes, bounded QA and deployment. It does not silently remove an explicit readiness requirement, extend the frozen window, expand a financial cap or turn controlled reconstructed journals/synthetic finality into historical/live originals.
- Separate requested X transaction check: `49j7e...` finalized with 711,269 lamports to the owner's wallet. Its related original wallet-signed funding transaction charged that wallet 85,000 lamports; automatic payout charged the app authority 5,000 network lamports. Current two-step fee split is recorded without pretending both fees were wallet-paid.

- Exact baseline-image SOL/USDC 1,000-recipient synthetic-bank workloads passed under0.75CPU/512MiB,32passes each; real two-leaf restored-original production-volume container kill/restart passed four cuts and eight signer-free recovery/duplicate passes. These remain distinct from live1,000-holder financial acceptance. Fresh complete BkLn census at slot531176688 proves12 nonzero owners only.
- Genuine source casesa94e52d718c063bf and320bd4fc2b84a024 remain unverified crash attempts. The first stopped before authority signing on changed SDK fee recipients; the second reached one RPC preflight rejection near nominal hash lifetime. Both wallet purchases were sold and their new empty ATAs closed. The second original signed projection was later removed by normal reconciliation; its missing raw-byte evidence is not fabricated.
- Final preventative source adds explicit unsigned-template lifetime refresh/seal, independent signed-original archive, confirmed context/horizon checks, and removes duplicate identical authority signing. A default-off enrolled-mint ancillary fence replaces the unproved three-source assumption with atomic cumulative limits and denied unbudgeted actors. Root final checks1098/1066/1023-required pass; the current-stage actual crash test and bootstrap decision remain open.
