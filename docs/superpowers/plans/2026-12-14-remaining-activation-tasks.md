# Remaining Devnet Activation Implementation Plan

> **For agentic workers:** REQUIRED SUB-SKILL: Use superpowers:executing-plans to implement this plan task-by-task. Root assigns exclusive file ownership before implementation; preserve existing independent review freezes.

**Goal:** Complete the source changes needed for one genuinely new Devnet private financial flow, then extend the same durable custody path across every remaining writer and acceptance case.

**Architecture:** Start with the existing fixed `reward-vault` preparation → global reservation → private signer → single transport → native terminal chain. Admit only that exact operation through the actual isolated custody owner, while a separate launch lane supplies genuine managed-source provenance. Add other families individually; app sessions, source descriptions and native quote facts never replace private admission, durable originals or terminal proofs.

**Tech Stack:** Existing Node/Solana libraries, actual isolation-version-2 PostgreSQL roles, root readonly policy/credential mounts, private HTTP and the existing immutable PG/FILE journals.

**Spec:** Root's remaining-source request; [flow matrix](../../devnet-mainnet-flow-matrix-2026-12-14.md), [current deployed status](../../devnet-first-status-2026-12-14.md), [custody contract](2026-12-14-global-custody-native-producer.md), [generation contract](2026-12-14-devnet-generation-admission.md).

## Global Constraints

- The user's renewed fix-all instruction authorizes source implementation and isolated engineering tests, including fixed private permits and deterministic QA signatures against a synthetic native bank. The earlier documentation-only restriction described the planning lane. Genuine keys, live financial transport, external provider posting and deployment remain separate from these tests. The user also authorized committing code and merging locally to main after verification; this does not request a remote push.
- Keep the deployed read-only preview separate from undeployed WIP. Its financial POST503 responses remain refusals, never successful acceptance.
- No JSON, callback, session marker, copied owner, caller cost, URL label or global activation flag may create a grant. Unsupported writers keep their selected-generation refusals.
- Preserve immutable economic aliases, unsigned messages, wallet contributions, consumed signer/send slots and uncertain originals across compatible releases/restarts. No reset or expiry-based rearming.
- Preserve actual fee/rent/priority policy and stricter existing floors. Aggregate authority liabilities leave at least 3,000,000,000 lamports; developer rolling cap stays 20,000,000 lamports. Separate app-owner/wallet costs stay separate. Independent price maximums remain at most 1 SOL/order and 5 SOL/day, subject to stricter pinned policy.
- Mainnet stays disabled. Its separate 15 SOL ceiling includes the protected 3 SOL reserve; it is not an authorization or funding allowance for this Devnet work.

## Review Focus

1. A valid permit or saved preparation is replayed against a different signer, message, operation, source or epoch: reject before key access; Task 1.
2. A launch source depends on setup that depends on that same source already existing: use a separate precreation permit and retained wallet approval; Task 3.
3. A late wallet/price signature arrives after freshness or source eligibility expires: retain exact bytes through the captured archive path before refusing new work; Tasks 3–5.
4. A lost response/COMMIT acknowledgement or restart occurs between preparation, reservation, signing and send: recover the same original, keep unknown holds, consume no new slot; Tasks 1, 3 and 6.
5. A worker, script, raw signer endpoint or compatibility path bypasses the selected private dispatcher: refuse before key/network dependencies; Tasks 2 and 6.

## Source baseline when planning began

The later [source verification record](../../evidence/devnet-activation-source-verification-2026-12-14.json) supersedes the implementation gaps below for the fixed vault issuer, prerequisite quote/eligibility, selected app mode/client, paired creator wallet capture and scoped writer refusals. Broader route integration, other families, operations and genuine acceptance remain open; the baseline is retained to explain their dependencies.

| Existing implementation | What remains in source |
| --- | --- |
| `server/devnet-generation-admission.mjs:createAdmission` has actual owner/source identities. | `requireSource`, `assertCurrent`, `requireRouterInitialization`, `requireRegistrationSetup`, `assertRegistrationSetupCurrent` and `requireTradeFeeSource` still use `unsupported`. The permit WeakMaps currently have no positive financial issuer. |
| `custody-preparation-producer.mjs` and `custody-prepared-execution.mjs` support fixed `reward-vault`, stable aliases, reservation references and original-only recovery. | First typed permit, reviewed positive key/sign/archive/send path and real-source acceptance. No wallet-required preparation kind exists yet. |
| Core operator-v2 and actual isolated app/writer factories; identity-v2 private redemption/session integration. | Live credential/HBA/mount qualification and externally reachable selected app flow. Identity graph proofs are separate from the public session epoch cache hint. |
| `devnet-generation-policy.mjs:assertDevnetGenerationRuntimeMode` permits selected app initialization only under restrictive preview. | A separately pinned app mode; simply setting preview false is rejected. `devnet-reset-preview.mjs` must retain its current prohibition on financial configuration. |
| Global native quote/terminal dispatch includes V3 funding, community and agency; agency global integration independently checked. | Fixed private preparation kinds and physical consumers for each family. Agency price-key runtime and promotion delivery/billing remain absent. |
| `custody-resident-client.mjs:createCustodyResidentClient` currently provides status-only `readHistory/execute/recover`. | Root is already implementing typed preparation/client integration; coordinate against that work rather than adding a second client. |

**Real launch ordering gap:** `routes/launch-registration.mjs` calls `chain.ensureVault` before publishing `state.launches` and `bindRegisteredSource`. Existing `inspectSource` requires both registered records. Task 3 must provide separately sealed, native-created **setup-pending** provenance for the fixed reward-vault setup only, then publish the complete registered source after native setup proof. Merely using a manually registered fixture source does not close this cycle.

## Parallel delivery map

| Lane / proposed owner | Exclusive deliverable | Dependencies / completion evidence |
| --- | --- | --- |
| A — Core + custody owner | Task 1: first typed custody permit and exact revalidation | Existing actual writer/native adapters; positive local actual-owner sign/archive/transport tests with every other kind still refused. |
| B — Launch owner | Task 3: precreation/router/setup wallet capture and private source publication | Can develop alongside A; genuine new mint is needed before first real reward-vault action. |
| C — Root / app integration | Task 2: explicit selected app mode, typed client and allowlisted private producer routes | Root's current client/global run; consumes A/B interfaces. No app writer credential or raw custody signature. |
| D — Rewards/trade/X owner | Task 4: typed trade event, payouts and wallet-paid preparation families | A + sealed identity relation + C; each family reviewed independently. |
| E — Agency/community owner | Task 5: independent price contribution and provider delivery/billing | Global budget/native adapters already exist; separate runtime/provider inputs required. |
| F — Root + operations/acceptance owner | Tasks 6–7: complete writer census, operations and genuine acceptance | Runs source census in parallel; financial enablement waits for the relevant family and operational gates. |

## Task 1: Issue only fixed reward-vault custody permits

**Files:** Modify `server/devnet-generation-admission.mjs`; create `server/devnet-generation-custody-source.mjs` and `tests/native-linux/devnet-generation-custody-source.test.mjs`; extend `tests/devnet-generation-admission.test.mjs` and `tests/native-linux/custody-prepared-execution.test.mjs`. Coordinate existing `custody-resident-signer.mjs`, `custody-resident-execution.mjs`, preparation/native-cost and journal owners before edits.

**Interfaces:** Existing `generation.requireSource(request)` and `generation.assertCurrent({permit,...request})` retain their callers. New internal `createGenerationCustodySourceAdmission({context})` resolves only the actual custody bootstrap/store; its fixed dispatcher supplies those two methods. A sign request binds the retained reservation, `custody-sign`, source/hash, intent/hash, phase, message/quote hash and exact signer. A send request additionally binds the complete archived wire hash. These are proposed implementations, not existing public grant constructors.

- [x] Write a positive actual-writer test for reward-vault only, plus wrong/copy/app owner, changed quote/message/signer/source/epoch, unsupported family, superseded release, stopped/draining and duplicate consumed-slot cases. Assert all rejection paths precede key/network getters.
- [x] Implement the issuer inside the existing private `sourcePermits` ownership boundary. Read the actual immutable journal row and native source/current policy; reconstruct the fixed quote and verify current budgets/roles. For initial vault setup, consume Task 3's separate actual setup identity rather than pretending final registration already exists. A supplied row/hash never substitutes for that read. Revalidate the same pins after awaits through `assertCurrent`.
- [x] Run the new focused native file and existing prepared execution/signer/transport suites. Require actual factory ownership, exact signed archive acknowledgement before exposure, single transport consumption, native terminal and lost-ACK/restart recovery. Keep all other kinds/router/registration/trade permits compile-closed.
- [x] Freeze source/evidence and obtain independent review before any operational permit rollout. Local positive engineering tests do not themselves authorize a real send.

## Task 2: Add a selected app mode and typed private producer access

**Files:** Coordinate Root's `server/custody-resident-client.mjs`, `server/index.mjs`, `server/application-services.mjs`; modify `server/devnet-generation-policy.mjs` only with Core. Add `tests/devnet-generation-selected-app.test.mjs` and extend `tests/native-linux/custody-prepared-execution.test.mjs`. Preserve `server/devnet-reset-preview.mjs` and existing preview tests.

**Interfaces:** Root's typed client consumes `{schemaVersion:1,kind:'reward-vault',inputs:{mint}}`, `{schemaVersion:1,preparationId,walletTransactionBase64}` and ID-only execute/recover. Private HTTP already implements `/custody/prepare`, `/custody/submit-wallet`, `/custody/execute`, `/custody/recover`; responses contain unsigned preparation data or sanitized SQL status. Proposed selected app mode is a separately reviewed/pinned runtime policy, with explicit route/family allowlists, not a generic `enabled` environment bypass.

- [ ] Pin startup tests for valid selected app reader + exact private references, absent/foreign tokens, Mainnet, inline writer/operator credentials, preview with financial references and unknown routes. Existing preview POST503 behavior must still pass.
- [x] Implement only reader/client routing (selected reward-vault backend; browser integration remains open). Keep wallet-identity authentication references separate from monetary transport references; no fallback. Public auth can reuse the sealed private identity flow, but a session or epoch cache hint cannot authorize a financial source or referral graph.
- [x] Exercise the actual composed app → private resident path over loopback with real isolated QA SQL roles, including authenticated unsigned preparation and sanitized terminal recovery. Add full-operation stop/drain tests before the first awaited dependency. Production startup/CLI and public route acceptance are separate checks.

## Task 3: Close the launch bootstrap cycle with durable wallet capture

**Files:** `server/devnet-generation-launch.mjs`, `server/routes/devnet-metadata.mjs`, `server/routes/launch-router-cosign.mjs`, `server/launch-router-cosign.mjs`, `server/routes/launch-registration.mjs`, `server/routes/pair-launch.mjs`, `launch-flow.js`, `launch-executor.js`; proposed new `server/custody-native-launch-adapter.mjs`, `server/custody-launch-preparation.mjs`, `server/devnet-generation-launch-setup.mjs` and `tests/native-linux/custody-launch-preparation.test.mjs`. Coordinate shared preparation/native-cost/SQL owners.

**Interfaces:** Existing `prepareLaunch`, `inspectLaunchPreparation`, `verifyNativeCreation`, `verifyRegistrationPolicy` and `bindRegisteredSource` remain the final native source chain. Proposed internal `createGenerationLaunchSetupAdmission({context})` supplies custody-only `inspectLaunchSetup({mint,preparationId})` and a private setup identity verifier for actual sealed native-created setup-pending records. Implement `requireRouterInitialization({mint,messageBase64,preparationId})` and registration setup as separate typed precreation capabilities, bound to the sealed creator/mint/metadata/beneficiary/payer preparation. A launch does not need to exist before its own canonical initializer; that initializer does not gain authority over an old mint/vault.

- [ ] Add exact canonical launch/router/setup message and required-signer inventory tests, including separate router initialization without Pump-create in the same message, wrong creator/mint, changed beneficiary/escrow, existing source, duplicate preparation and cross-epoch refusal.
- [ ] Extend private preparations with a reviewed wallet-required kind. Capture the archive writer before returning the wallet prompt; verify the returned partial cryptographically against the saved message and wallet signer inventory, reject custody signatures, and retain late replies before any fresh eligibility await. Keep secrets/mint key material outside HTTP payloads.
- [ ] Route selected launch preparation/registration through the actual private producer rather than letting the app update sealed source buckets. Seal the genuine signed creation and verified setup-specific preconditions before vault setup, without publishing a completed launch. Add an explicit fixed setup-source variant to the preparation/native quote schema and verifier only for reward-vault setup; keep ordinary `inspectSource`, trade and other families unable to adopt it. After native setup proof, run full registration policy checks and atomically publish/bind the final source. Use actual native birth slot + block time + release/baseline checks. Add restart/unknown-ACK/changed-policy recovery and real route-ordering tests; paired creation remains its own supported kind or stays refused.

## Task 4: Implement trade-event and wallet-paid family producers

**Files:** `server/devnet-generation-trade-quote.mjs:createGenerationTradeQuoteProducer`, `server/devnet-generation-trade-fee.mjs:createGenerationTradeFeeAdmission`, `server/app-trade-referral-service.mjs`, `server/app-trade-referral-claims.mjs:createAppTradeReferralClaims`, `server/x-wallet-prefund.mjs:executeXWalletPrefunding`, `server/x-wallet-claim-source.mjs`, `server/x-wallet-chain-actions.mjs`; extend fixed preparation/native adapters only after their own review.

**Interfaces:** Existing `prepareTradeFeeQuote`, `verifyTradeFeeSource`, `bindTradeFeeSource`, `inspectSource` and `requireTradeFeeSource` become narrowly composed private producer operations. Trading an existing external coin can produce a new fee event; it cannot grant managed-launch/vault authority. Wallet-paid kinds use the Task 3 exact-message capture contract, then the existing global reservation API.

- [ ] Wire app-reader routes to private sealed quote/receipt/first-touch producers; retain the exact published fee policy and sealed locked referral relation. Require native same-transaction fee deltas and unique quote/event ownership, with per-level payout association. Never replace missing graph authority with SIWS session/cache JSON.
- [ ] Add X/wallet-paid funding, paired phases, payout/bitmap/expiry/cleanup and V3 allocation funding as separate fixed kinds. Preserve actual payer inventory, wallet-before-authority ordering, private independent signatures and exact old originals. No relabeling generic X work as ordinary authority funding.
- [ ] Prove positive native work and duplicate/concurrent/late-wallet/restart cases per kind. Preserve Daily scoring for new trade events on existing coins while requiring separate native managed funding authority for payments. Do not mark Daily/paired/X/holder acceptance complete from adapter facts alone.

## Task 5: Independent price contribution and genuine provider delivery

**Files:** `server/custody-native-agency-price.mjs`, `server/custody-native-agency-adapter.mjs`, `server/price-signer-bootstrap.mjs:loadPriceSignerRuntime`, `server/price-signer-service.mjs:createPriceSignerServer`, `server/price-signer-journal.mjs`, `server/custody-budget-policy.mjs:requireCustodyAgencyPriceBudget`; proposed new `server/custody-price-resident.mjs`, `server/custody-agency-delivery.mjs`, `tests/native-linux/custody-price-resident.test.mjs` and `tests/custody-agency-delivery.test.mjs`. Community `verifyCommunityDelivery` proves chain delivery, not agency provider publication.

**Interfaces:** Add an actual isolated independent price-component owner and exact-message contribution/archive service; the legacy injectable `/sign` service is not a selected custody grant. Agency promotion requires a fixed provider intent/delivery identity plus its own exact native billing original; `agency-promotion-v1` remains unsupported until both exist.

- [ ] Implement price component startup/public policy/independent RPC/role pinning before key access; bind its contribution to the immutable preparation and global price-signer principal hold. Retain authority-last signing and exact late contribution archive; API receives only sanitized status. Test stricter caps, cross-authority holds, source drift and recovery without new signing.
- [ ] Specify one actual provider's authenticated delivery/retrieval contract, idempotency key and immutable campaign/recipient/content identity. Implement proof retrieval/verification and independent native billing/receipt association. Outbox rows, publisher callbacks, post IDs and acknowledgement labels cannot mint payment or delivery authority.
- [ ] Require genuine provider delivery/billing acceptance separately from synthetic native buyback/LUT evidence. No external post, payment or provider action is authorized by this plan.

## Task 6: Cover every physical writer and recovery path

**Files:** Existing physical paths include `server/transaction-signing.mjs`, `server/remote-signer.mjs`, `server/automatic-reward-chain.mjs`, `server/community-claim-chain.mjs`, community approval/execution/close journals, `server/agency-execution-journal.mjs`, `server/developer-auto-release.mjs`, `server/developer-release-journal.mjs`, `server/app-trade-referral-claims.mjs`, `server/collection-transaction.mjs`, `server/creator-settlement-transaction.mjs`, X/paired workers, `server/api-financial-workers.mjs`, `server/background-maintenance.mjs`, and financial CLI scripts. This is an entry map, not a complete census certificate.

**Interfaces:** Each selected physical signer/sender consumes the appropriate actual journal reservation/archived original/transport permit. Legacy ordinary inactive behavior stays compatible; selected work that has no fixed producer stays unavailable before dependencies.

- [ ] Produce a maintained call-site inventory with `rg -n -g '*.mjs' -g '*.js' -g '!tests/**' -g '!tmp/**' -g '!node_modules/**' -g '!dist/**' 'sendRawTransaction|sendAndConfirmTransaction|signAndSendTransaction|sendTransaction|signTransaction\(|partialSign\(|sign\.detached|\.sign\(' .`, including root launch/trade/browser modules. Trace imports, indirect remote signer calls, wallet send APIs and recovery rebroadcasts. Classify each exact call site as wallet-only, private custody adapter, read-only or selected-refused; do not run the scripts.
- [ ] Migrate one family at a time, including automatic expiry/close, batch/residual funding, admin/operations withdrawal, refund/escrow, maintenance and retry paths. Add shared-payer concurrent holds, archived late signatures, lost COMMIT/send acknowledgement, restart/drain and exact terminal accounting tests. Recovery is not permission to rebroadcast outside the same one-send journal.
- [ ] Add negative call-site regression checks so new selected routes/workers/CLIs cannot reach raw key/send or generic remote signing. Independently review each family's positive path. Only a complete census plus joined actual tests can support global writer coverage.

## Task 7: Production qualification and genuine acceptance inputs

| Gate | Remaining software/deliverable | External input or separate authorized operation |
| --- | --- | --- |
| Runtime identity/storage | Actual CLI/app/resident/operator composed startup; shutdown/drain, backup/restore, current pins and readable redacted history; exact immutable source image and full passing inventory | Real isolated credentials/HBA/SCRAM, root readonly mounts, host identities, reviewed policy/program/baseline and credential rotation. Disposable TRUST fixtures are insufficient. |
| First real flow | Tasks 1–3 plus one exact new-source reward-vault original, native terminal and repeat/restart recovery | Genuine new post-baseline launch and owner-approved Devnet payer/authority roles; current finalized RPC; measured fee/rent balance sufficient for unchanged floors/caps. Old testing cases remain consumed/closed. |
| Price/provider families | Task 5 private component, provider verifier and billing original | Independent public price policy/RPC/feed qualification and actual provider account/delivery evidence; no key contents in docs or API. |
| All product flows | Per-family positive + wrong-owner/source, duplicate, expiration, crash/restore and net debit/credit acceptance records | Actual owner wallet/X/admin/cohort journeys, genuine payments and scale/endurance evidence. Historical closed Daily/admin/Quick Buy positives are not reusable test funding. |
| Release closeout | Root merges inventory, runs full current security/native/build budgets and freezes reviewed source/dependencies; family-specific capability report | Deployment/rollback/guardian/operations handoff and real canary authorization remain separate decisions. No blanket `financialAdmission:true`. |
| Mainnet | Complete Devnet closeout, then all selected-program application/custody/economic tests and the existing 14-case acceptance plan | Exact Mainnet executable/ProgramData, treasury/custody/cold approvals and complete quoted costs within unchanged ceiling; currently unaccepted. |

**First real flow completion:** An authenticated app request reaches the actual private producer, references a genuinely new managed source, creates exactly one unsigned preparation/reservation, archives the required signatures before response, consumes one native send attempt, proves the exact finalized terminal and recovers it by preparation ID after restart without a new quote/signature/send. Unsupported families and the deployed preview remain closed. Retain receipts and exact source/role/configuration hashes; a 503, synthetic native bank or forged capability cannot satisfy this definition.

**Highest-value next coding lane:** Task 3's private standard launch/setup intake, exact retained wallet/mint contribution capture and ordered source publication, coordinated with the completed fixed reward-vault backend. The existing creator-consent proof does not approve platform economics or implement the agency-dependent Standard contract. A separately pinned platform policy and actual supported transaction shape must precede financial admission. Tasks 4–7 remain independently open.

**Evidence references:** [Identity v2 freeze](../../../tmp/wallet-referral-integration-freeze-20261214-v2.json), [Core operator v2](../../../tmp/devnet-postgres-isolation-v2-tests-20261214.json), [prepared HTTP review](../../../tmp/custody-prepared-http-review-checkpoint-20261214.json), [agency global closure](../../../tmp/custody-agency-global-integration-independent-closure-20261214.json), [portable inventory delta](../../../tmp/security-inventory-delta-20261214.json). Local frozen packets qualify their own snapshots; they do not certify deployment or genuine payment acceptance.


## Public custody integration checkpoint — 2026-12-14

Task 2 now includes the selected app runtime and creator-authenticated reward-vault prepare/execute/recover routes. Recovery lookup reads an existing preparation only; it cannot mint a replacement original. Actual composed public/private HTTP tests cover one key use, archive-before-send, terminal recovery, duplicate requests, wrong-owner refusal, and release/source revocation. Final full-suite qualification is recorded separately in the integration evidence packet.

Task 3 adds exact creator-consent verification for standard protected launch proposals. Its proof explicitly retains `platformEconomicsApproved:false` and `financialAdmission:false`. Platform economics approval, wallet capture, full private launch production/publication, and browser integration remain open.

Task 6 has a maintained lexical census and full source/evidence/guard fingerprints: 396 sites across 181 context files, including 159 unsupported-unverified sites. This is partial semantic coverage. Added early selected-mode refusals do not qualify the refused product families.

Genuine Devnet acceptance and Mainnet readiness remain incomplete. This checkpoint authorizes no live signature, transport, provider action, deployment, or Mainnet activation.
