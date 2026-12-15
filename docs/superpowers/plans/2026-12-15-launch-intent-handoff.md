# Launch intent handoff implementation plan

> **For agentic workers:** REQUIRED SUB-SKILL: Use superpowers:executing-plans to implement this plan task-by-task. Steps use checkbox (`- [ ]`) syntax for tracking.

**Goal:** Preserve the generation, launch kind and metadata hash actually signed by the retained mint while its asynchronous callback runs.

**Architecture:** Capture signed statement inputs before invoking the existing local mint callback. Construct the returned handoff from that snapshot. No authority, wallet prompt, transaction or admission capability is added.

**Tech Stack:** Existing JavaScript and Node test runner.

**Spec:** Existing mint intent contract in `src/features/shared/devnet-generation-intent.js`; remaining launch gates in `docs/retired-token-cleanup-status-2026-12-15.md`.

## Global Constraints

- Preserve router/registration refusal and financial admission false.
- No remote, deployment, on-chain, Git branch or commit mutations.

## Review Focus

- Caller mutation during local signing must not relabel the signed epoch.
- Callback mutation must not relabel signed launch kind or metadata.
- Compatible runtime releases must retain the same intent statement.
- Invalid signature lengths must continue to refuse.
- Local mint intent must not introduce a wallet approval.

### Task 1: Preserve signed handoff identity

**Files:** Modify `src/features/shared/devnet-generation-intent.js`; test `tests/devnet-generation-launch-client.test.mjs`.

**Interfaces:** Existing `createGenerationMintIntent(options)` returns its frozen intent descriptor; `generationMintIntentStatement(options)` remains unchanged.

- [x] Add regressions for paused caller epoch mutation and callback kind/hash mutation, checking original handoff fields and actual signatures.
- [x] Run `node --test tests/devnet-generation-launch-client.test.mjs`; the two new cases failed before the fix for relabeled generation/kind.
- [x] Snapshot the signed identity before callback invocation and return it after the await.
- [x] Run the focused file (4/4) and the exact `npm test` script equivalent, `node scripts/security-tests.mjs --layer unit` (npm is absent from this shell's PATH).
- [x] Report exact changes and outstanding economics/producer/browser integration gates to the coordinator. No commit is authorized.

The remaining Standard producer, router/setup publication and browser transaction capture still require independently approved platform economics and a supported agency-bearing Standard message. The existing readonly service fee policy and creator consent do not satisfy those gates; financial admission remains false.
