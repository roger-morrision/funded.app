# Agency delivery and billing verification implementation plan

> **For agentic workers:** Use superpowers:executing-plans to implement each task and retain its red/green evidence.

**Goal:** Bind promotion evidence to its immutable delivery and account for every native billing movement before recognizing payment.

**Architecture:** Keep provider delivery separate from its Solana billing receipt. Strengthen the existing legacy verifier and worker first; selected custody promotion remains refused until a fixed authenticated provider producer and native integration are independently qualified.

**Tech stack:** Existing JavaScript modules, Node test runner and Solana transaction codecs.

**Spec:** `docs/remaining-tasks-parallel-handoff-2026-12-15.md`, W4.

## Constraints

- No publishing, provider charge, live signature, host mutation or Mainnet activation.
- Preserve budgets, originals, native refusals and financial admission boundaries.
- Fixture signatures are local engineering evidence, never genuine delivery acceptance.
- Coordinate shared custody, source, runtime and inventory changes with C5.

## Review focus

- Wrong post identity/text/time must fail before billing.
- A copied or modified transaction signature must not prove payment.
- Payer fees and receipt rent must balance exactly, including payer-as-recipient.
- Unrelated SOL/token movement must not be accepted as the saved payment.
- Provider disagreement after an uncertain original must not authorize replacement.

## Task 1: Exact native billing proof

Files: `server/agency-promotion-proof.mjs`, `tests/agency-promotion-proof.test.mjs`.

- [x] Add a compiled, locally signed fixture and negative cases for forged signatures, unexplained payer/read-only account debits and token movement.
- [x] Run the focused file: positive passed, three negative cases failed before repair.
- [x] Verify the exact single signature and all-account lamport conservation; reject unexplained token movement.
- [x] Run focused regressions and existing agency suites; independent read-only review found no additional billing-proof blocker.

## Task 2: Immutable delivery binding

Files: `server/agency-promotion-executor.mjs`, `server/agency-promotion-proof.mjs`, focused promotion tests.

- [x] Reproduce a returned provider record whose post ID/text/time differs from the saved outbox event.
- [x] Check exact saved identity/text and delivery time before constructing a billing intent.
- [x] Prove the observation callback receives the saved event across uncertain billing, and replacement evidence is refused. The injected journal in this test does not prove native accepted-send recovery.
- [x] Report remaining fixed-provider/selected-custody integration and authentic acceptance gates explicitly.

Review ruling: compare the delivery lower bound at second precision, matching the existing native postedAt representation. A provider timestamp truncated to the same queue second remains usable; the previous second is refused. The new same-second case failed before this correction and passed afterward.

## Task 3: Standalone authenticated read-only producer

Files: new `server/custody-agency-delivery-{config,http,provider}.mjs`, `tests/custody-agency-delivery.test.mjs`, isolated native-only test/helper after coordinator clearance.

- [x] Reject caller observations, callbacks, credentials and copied capabilities before effects.
- [x] Bind actual primary bootstrap, store, genesis and configuration to exact durable intent/outbox originals.
- [x] Read only fixed api.x.com endpoints with explicit bundled CA roots, TLS identity checks, no redirects/agent override, 32 KiB body/16 KiB headers and 15-second deadline.
- [x] Exercise transport policy with privileged local mocks; this does not qualify authenticated live delivery.
- [ ] Prove actual Linux readonly mounts, owned PostgreSQL/outbox and producer identity with isolated synthetic HTTP observations.
- [ ] Independently review the completed producer and central optional configuration pins.

Selected native billing/source composition is a later engineering gate. The producer returns no financial, signing or transport authority. No production profile is enabled, and no authentic publication is claimed.
