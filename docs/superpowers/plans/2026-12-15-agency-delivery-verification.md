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

Provider native attempts retained: first source `7b87549cb8babaa249cf6e1deec71c4925e549db7d4b71a32b22200193b4bd0c` failed one case. Its unchanged-source observer diagnostic `a945fc4f025246640ee813d060b1d7910d254063c963767ad6418a8d4c12693d` identified the strict selected-X predicate. Actual completed Standard publication selects only the two buyback agents. That refusal remains correct; no provider/TLS or funds failure was inferred, and all five owned resources were cleaned up after each run.

## Task 4: Optional paid promotion construction

The coordinator approved a separate, default-off typed path using existing Pro/Premier economics. Standard's exact two-agent policy remains unchanged. Actual `launch-flow.js` constructs its SOL service instructions once and independently adds the quoted RICH burn; the new constructor preserves both components once each.

Files: `server/custody-launch-promotion-policy.mjs` and its tests (independently reviewed dependency); new `server/custody-launch-promotion-build.mjs`, `tests/custody-launch-promotion-build.test.mjs`, `tests/helpers/custody-promotion-build-fixture.mjs`.

- [x] Validate exact projected policy, current captured economic pins, mint-bound quote and three-agent creator terms without minting authority.
- [x] Build one exact BurnChecked instruction, agency initializer, actual SDK Pump instructions, unchanged reserve and one existing SOL service fee, with exactly two unsigned owners.
- [x] Check native RICH mint/program/ATA/owner/decimals/frozen/delegate/close/balance/raw-unit bounds and contextual lookup/lifetime reads.
- [x] Refuse packets over 1,232 bytes before approval or transport. The positive lookup is synthetic, not operator provisioning evidence.
- [x] Reproduce and repair an async canonical-data race: descriptor-safe snapshots precede the first await; mutable caller objects cannot replace reviewed packet or registration fields.
- [x] Independently review the constructor and repair, then verify 17 focused cases without skips.
- [ ] Implement and qualify actual primary-owned native pricing and immutable SQL quote issuance; public quote JSON remains insufficient.
- [ ] Wire creator consent, intake, setup eligibility and private publication through a separately branded promotion branch.
- [ ] Qualify provider readback and exact native billing through that eligible published source.

Construction outputs remain unowned data with financial, signing and transport flags false. Neither fixture codecs nor current projected policy data establish native pricing, private quote ownership, an actual lookup fit, funded eligibility or live acceptance.

## Task 5: Owned quote and outbox repositories

The three-file private promotion quote producer/repository stage is independently reviewed. It uses finalized native reserves and a fixed fetched SOL/USD reference, preserves a permanent mint-and-payer original, rejects tier or release changes, and rereads the owned SQL clock after native checks. Twenty portable cases passed; actual factory/SQL/native positive qualification remains open.

Independent outbox review identified a separate connection provenance gap: the provider opened the general X store with ambient TLS settings and an unqualified relation. The replacement repository reads only five fixed columns from `public.x_post_outbox` using the initialized owner pool. Exact row readback, SQL clocks, owner/isolation changes and uncertain finalizers are covered by seven new portable cases. The provider accepts only the actual store's narrow getter, retains its receipt, and never closes the shared pool.

- [x] Replace the separate provider pool with a fixed owned-repository consumer; independent review accepted the isolated module and consumer.
- [x] Verify the local promotion/provider composition once: 39 cases, no failures or skips.
- [ ] Centrally integrate actual primary-owned repository getters, sealed quote bucket and lifecycle hooks.
- [ ] Prepare a separate optional, column-limited operator outbox read contract. Current profiles and roles stay unchanged.
- [ ] Qualify actual owned PostgreSQL reads with missing-permission refusal and an explicit disposable optional grant.
- [ ] Complete the dedicated promotion creator, setup, native RICH burn and publication branch before retrying eligible-X provider/native billing qualification.

Current custody fixtures lack outbox SELECT permission. This remains a refused capability, distinct from the preserved selected-X source refusal. No production or fixture privilege has been added by this stage; portable recording pools do not prove actual SQL identity, TLS or provider acceptance.
