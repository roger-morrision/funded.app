# Mainnet observation snapshot repair

> **For agentic workers:** Use superpowers:executing-plans for this bounded repair.

**Goal:** Keep read-only candidate and funding observations bound to the exact inputs selected before asynchronous RPC reads.

**Architecture:** Retain owned copies of the already validated public candidate, plan, ELF bytes, and budget inputs. Capture direct funding payer and allocation sizes before the first await. Preserve all review, funding-ceiling, reserve, and no-activation checks.

**Tech Stack:** Existing Node.js observation/quote modules and node:test.

**Spec:** The exact-candidate and protected-reserve contracts in `scripts/mainnet-candidate-observation.mjs` and `scripts/mainnet-contract-budget.mjs`.

## Tasks

- [x] Reproduce caller mutation across RPC awaits in candidate observation, funding observation, and selected budget quoting. All three regressions fail against the original code.
- [x] Retain public inputs and bytes before RPC awaits; keep invalid candidate validation before reads.
- [ ] Verify focused observation/budget tests and the integrated required suite; independently review the changes.

## Review focus

Candidate report metadata and ELF comparisons must describe the same selected bytes; reports must not retain caller-owned candidate binary metadata. Payer, allocation size, reserve, and explicit budgets must remain coherent through each await. Wrong-chain/malformed reads and unknown budgets still refuse. Read-only reports never authorize signing, funding, deployment, or Mainnet activation.
