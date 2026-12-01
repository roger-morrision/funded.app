# Single-approval launch implementation plan

> **For agentic workers:** REQUIRED SUB-SKILL: Use superpowers:subagent-driven-development or superpowers:executing-plans to implement this plan task-by-task.

**Goal:** Minimize Phantom approvals by executing and authorizing a launch in one atomic Devnet transaction.
**Architecture:** An additive program entry point compacts and executes the existing launch instructions. Transaction-bound authorization replaces metadata and policy message prompts while retaining legacy recovery.
**Tech Stack:** Anchor/Rust, Solana web3.js, existing Node/Vite services and Phantom relay.
**Spec:** [Design](2026-12-01-single-approval-launch-design.md)

## Constraints

- Devnet funded.vip only; keep richpad.fun/Mainnet unchanged.
- Keep existing fee policy, beneficiary routing, protected reserve and immutable rules.
- Never bypass wallet warnings, packet limits, finality, signature checks or accounting evidence.
- No personal-wallet signatures or financial approvals automated.

## Tasks

- [x] 1. Add fail-first JS codec/packet and Rust decoder/rollback tests; implement additive `launch_atomic_v1` and shared codec without changing existing layouts.
- [x] 2. Add fail-first authorization tests; implement mint-signed preparatory metadata and finalized atomic intent proof; preserve legacy signature verification and expand inner-instruction receipt proof where needed.
- [x] 3. Add fail-first client tests; integrate mint metadata signer, intent hash, one transaction, atomic promotion/developer escrow, and no-message registration behind capability gating.
- [x] 4. Build program and image, run focused then complete security tests; update CCE index if available, independently review and fix important findings.
- [x] 5. Freeze exact source/image/ELF evidence; upgrade Devnet with authority reserve and existing-state checks; perform bounded real QA tests using existing in-app wallets; deploy verified Devnet capability and confirm richpad.fun unchanged.

Live evidence: [results](2026-12-01-single-approval-live-results.md). CCE was
unavailable in this environment; targeted repository reads were used instead.

## Review focus

- Packet size includes Phantom compute-budget additions and maximum allowed names/URIs.
- A failing reserve, escrow, burn or fee step must roll back creation and initialization.
- Metadata/intent tampering, wrong network, wrong mint, wrong creator and stale config must fail closed.
- Legacy launch recovery must retain original receipts and cannot recreate or pay again.
- No CPI may gain signing privileges beyond the approved creator/mint transaction.
