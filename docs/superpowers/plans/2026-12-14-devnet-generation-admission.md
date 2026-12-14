# Devnet Generation Admission Implementation Plan

> **For agentic workers:** REQUIRED SUB-SKILL: Use superpowers:subagent-driven-development or superpowers:executing-plans to implement this plan task-by-task. Steps use checkbox syntax. This plan authorizes no deployment, financial activation or new spending.

**Goal:** Admit typed, native-verified new-generation financial sources after a fixed Devnet baseline: managed V3 launch sources and genuine new app-trade fee events, while preserving legitimate preparation and original evidence.

**Architecture:** A stable generation identity binds the baseline, reviewed deployment, quarantine and actual PG/FILE generation; a separate current release pin permits ordinary reviewed code redeployment without resetting it. A typed durable registry distinguishes launch preparation/creation/registration from finalized trade-fee event sources. HTTP, workers and physical mutation boundaries share private admission objects; historical proofs and late archival remain possible without granting transport.

**Tech Stack:** Existing Node 24 ESM, PostgreSQL keyed ledger, Solana web3/Pump SDK, signature/message/native-proof helpers and the reward FILE repository. No new package or Rust/on-chain change.

**Spec:** The owner's Devnet testing-reset instruction and [Devnet testing reset and deployment plan](../../devnet-testing-reset-deployment-plan-2026-12-14.md). Generation isolation does not implement the separately incomplete paired payout journal or establish live acceptance.

## Global Constraints

- Default inactive on unmarked stores. An absent policy on ordinary Mainnet preserves existing behavior; a previously generation-marked Devnet store cannot become inactive or Mainnet by dropping the policy. Explicit activation on anything except literal Devnet server/browser clusters refuses before secret/store/custody loading.
- No caller flag, supplied slot, copied JSON proof, environment ENABLED switch or imported launch row grants admission.
- Native launch-creation slots and native trade/application-fee event slots must be positive safe integers strictly greater than the fixed finalized baseline. These are distinct source kinds; an existing traded asset is not an old trade event. Missing/equal/older source slots refuse.
- Preserve reviewed program/hash, on-chain accounts, fee allocation, custody, protected payer floors and every existing cap. Admission supplements all current source, wallet/X, receipt and program-interval checks.
- Reset preview refusal has precedence over valid generation admission. Removing preview/activating roles remains a separate operational decision.
- Closed/consumed QA and bootstrap cases stay closed. Do not import old source-fence controls, jobs, schedules or approvals as fresh authority.
- Guard the financial SOURCE identity. A quote, eligibility, payout, traded or protocol RICH asset referenced by a new source need not itself be newly minted.
- More precisely, guard the typed economic source: managed V3 work uses its admitted launch/source mint; app-trade commissions use the actual trade+fee receipt. Do not apply the managed-mint quarantine or creation-age requirement to an external traded asset merely used by a new trade event.
- Ordinary reviewed code redeploys keep generation identity/baseline/source bindings and original evidence unchanged. Program hash, authority/keeper or actual storage identity changes are separate migrations, not automatic release compatibility.
- Preserve all previous required security-case tuples. No substitute unavailable gate counts as native positive acceptance.
- Implementation and verification here perform no SSH, service operation, program upgrade or live financial call.

## Review Focus

- Before creation there is no launch row: metadata, separate router initialization and atomic creation need a narrow exception, not arbitrary unregistered-source authority (Task 2).
- Native creation may succeed before registration crashes: finish the same receipt after restart without another creation/initializer/approval (Task 2).
- Unindexed chain vaults and imported pending attempts bypass fresh-payment loops: guard direct and recovery transport (Tasks 3–5).
- A signer can finish after its permit becomes ineligible: archive the result before refusing response/delivery/transport (Tasks 2, 4–5).
- Common WSOL/USDC/RICH references and historical proof inspection remain usable for new sources without admitting those assets as old vault sources (Tasks 1, 5).
- Fresh app-trade fee events on existing external coins use native event admission, not managed-launch admission. Their scoring evidence is distinct from Daily funding authority (Task 5).
- A compatible code release advances only the runtime pin; sticky generation identity, source hashes, consumed cases and original evidence remain unchanged (Tasks 1, 6).

## Source facts driving the design

- server/launch-verification.mjs:86–109 returns actual Pump signature, slot, blockTime, payer and mint. The generation wrapper must additionally enforce safe positive slot > baseline.
- server/routes/launch-registration.mjs spreads that proof into record and saves state.launches in store.update after existing policy/atomic/agency/service-fee/reserve/escrow checks. It invokes chain.ensureVault BEFORE final launch publication.
- server/routes/pair-launch.mjs stores native proof in state.pairLaunches. A plain paired listing is not a protected V3 source.
- server/routes/devnet-metadata.mjs verifies signed metadata, publishes it and reserves a symbol. server/launch-protections.mjs already requires a new mint for a new symbol reservation.
- launch-flow.js retains the generated mint keypair. launch-executor.js has the wallet-signed partial wire BEFORE router co-signing and supports a separate initialize-mint-router step. Do not require Pump create inside that separate initializer message.
- server/launch-router-cosign.mjs reviews exact authority initializer use; its HTTP request currently passes only message bytes. Active generation mode must bind the already available wallet approval and retained preparation.
- server/v3-buyback-dashboard.mjs explicitly discovers unindexed policies after app clearing. Empty PG does not isolate old on-chain vaults.
- server/community-claim-index.mjs iterates retained ledger.communityDrops, not arbitrary chain discovery. Reintroduced drop records can still reach default-enabled auto-close.
- server/reward-scheduler.mjs runs expiry/recovery before its fresh plan loop. “recoveryOnly” is not itself evidence of no transport.
- server/app-trade-referral-service.mjs creates a UUID quote for an arbitrary Pump/PumpSwap traded asset. app-trade-referral-receipt.mjs verifies one real finalized trade, exact same-transaction fee transfers/deltas, immutable quote/policy/upline and returns native slot/signature. It requires no launch row or new asset mint.
- server/app-trade-referral-claims.mjs keys payments by quoteId:level, retains full signed active attempts and failed history, and may rebroadcast in reconcile(). Source uniqueness is one immutable trade/fee event per quote, not one payout transaction across all three referral levels.
- server/daily-bonus-referrals.mjs re-verifies app-fee receipts for Daily referral scoring. daily-bonus.mjs explicitly permits those events through app-fee quote coverage outside registered-launch mint coverage; it must not be replaced by a new-mint filter.

## File ownership and execution waves

Wave 0 freezes the core API before parallel changes. Run at most three implementation tracks together; the coordinator owns shared wiring/inventory.

| Owner | Exclusive files | Deliverable |
| --- | --- | --- |
| Coordinator/core | New server/devnet-generation-policy.mjs, server/devnet-generation-admission.mjs, server/devnet-generation-registry.mjs; server/postgres-store.mjs, server/postgres/ledger.mjs, server/store.mjs, server/index.mjs, server/application-services.mjs, server/v3-launch-config.mjs; config/security-tests.json | Policy, actual-store binding, registry, startup, final inventory |
| Launch/HTTP | New server/devnet-generation-launch.mjs and src/features/shared/devnet-generation-intent.js; launch-flow.js, launch-executor.js; src/app/controllers/launch-review.js, src/app/controllers/launch-submit.js, src/app/controllers/fee-readiness.js; src/features/launch/pair-launch.js; Task 3 routes and server/launch-router-cosign.mjs | Precreation/registration, client propagation, HTTP admission |
| Community/agency | Task 4 community/developer/agency mutation modules; scripts/run-agency-worker.mjs | Direct boundaries and worker selection |
| Rewards/funding | New server/devnet-generation-trade-fee.mjs; Task 5 chain/X/reward/Daily/paired/app-trade modules | Native trade-fee adapter, direct funding, recovery and scheduler boundaries |

Only the coordinator edits server/background-maintenance.mjs, server/api-financial-workers.mjs and server/x-funding-reconciler.mjs after receiving narrow requirements from each track. Each track owns new test files named below. Never edit another owner's file or shared inventory concurrently.

---

## Task 1: Immutable policy, native registry and shared API

**Files:** Create the three core modules above; modify coordinator store/startup files. Create tests/devnet-generation-policy.test.mjs, tests/devnet-generation-admission.test.mjs and tests/native-linux/devnet-generation-registry.test.mjs.

**Policy:** Canonical JSON at fixed /run/funded-devnet-generation/policy.json, root-owned regular nonsymlink file in readonly bind, bounded 32 KiB. Pin exact bytes using FUNDED_DEVNET_GENERATION_POLICY_SHA256 and select the fixed path using FUNDED_DEVNET_GENERATION_POLICY_FILE. Missing both requests inactive mode, permitted only on an unmarked store; only one present or any invalid configured policy refuses. No HTTP upload or environment “enabled” fallback.

Exact schema, unknown fields rejected:

    {
      version: 2,
      generation: {
        generationId: string, cluster: "devnet", genesisHash: DEVNET_GENESIS_HASH,
        baseline: { slot: positive safe integer, blockhash: canonical public key },
        deployment: { programId, programDataSha256, authority, keeper },
        appTradeFees: {
          treasury: canonical public key, referralVault: distinct dedicated public key,
          tradeBps: existing approved trade fee, policyRevision: positive safe integer,
          policyHash: canonical hash of {policy:createTradeReferralPolicy(published.split),
            policyRevision:published.revision, tradeBps:actualServiceFees.tradeBps}
        },
        storage: {
          databaseName, databaseRole, databaseServerIdentitySha256,
          rewardFilePathSha256
        },
        quarantine: {
          managedSourceMints: unique canonical source-mint array,
          closedQaSourceMints: unique canonical source-mint array,
          closedCaseInventorySha256: 64-character digest
        }
      },
      runtimeRelease: {
        serial: positive safe integer, build: 40-character source SHA,
        previousReleaseDigest: null or 64-character digest,
        configurationSha256: 64-character digest,
        databaseUrlSha256: 64-character digest
      }
    }

No secret, mutable health row, new cap or spending authorization belongs in this file. The closed-case digest binds the separately preserved inventory; it grants no acquisition. Capture baseline once after old-generation retirement and fresh-store identity verification; restart cannot select a different baseline.

Compute generationIdentityDigest over canonical generation ONLY. Compute runtimeReleaseDigest over generationIdentityDigest plus canonical runtimeRelease. The environment file hash pins the whole current operator file but is not a source identity. Build/config/connection-credential pin changes can advance a compatible release while the stable generation remains identical; actual deployment/storage identity changes cannot. Do not bind old source rows, mint-possession signatures or evidence hashes to the whole policy file hash or current build.

The predeployment v2 source-provenance correction adds the immutable public app-trade economic pin; no live v1 generation markers were provisioned. Frozen v1 artifacts remain historical review evidence, and the new exact parser refuses the old schema. This is a stable-identity schema correction before initial provisioning, not an ordinary compatible code redeploy or permission to reset an existing epoch. Preserve public treasury CmhmRtKYExJC76R5nsPV9ovPYacoEQFEL7VhaKRZmLy2, referral vault 4RJVZeopRvJPBXYYzWxQbF7zBDkMUGbUPZ8Rsxi2pjRc, tradeBps100 and the actual approved published referral policy. The public continuity evidence is tmp/devnet-public-referral-role-20261214.json; it grants no current financial acceptance. Synthetic engineering policies use separate disposable fixture public identities and cannot enable a production financial permit.

Original app-trade quotes are constructed by the fixed read-only producer from actual owned PG policy/upline, contextual native mint accounts and immutable root policy destinations. They use server UUID/time and the existing quote limits; no signer getter runs. New bound quotes require private exact-state producer provenance, and their entire original JSON becomes immutable. An old unbound observation may stay historical but cannot acquire generation labels. Native trade slot must exceed both baseline and original quote preparation slot. New source plus incoming receipt (or launch plus source) is inserted by the private fixed native producer in the same exact owned PG transaction; ordinary JSON, copied output, another repository owner and a rolled-back prior state cannot substitute. Source inspection still repeats full native verification after commit/reopen. No generic mark/register callback or financial permit is introduced.

Persist immutable generation identity plus a small append-only release history and activeRuntimeReleaseDigest in devnetGenerations. Initial serial 1/previous null bindings are seeded once as part of the root's already-authorized fresh PG/FILE provisioning, before application financial activation; active app/worker startup validates them and never initializes absent generation markers. Keep this a narrow offline provisioning transaction/fixture, with no HTTP route or normal runtime fallback. Merely empty financial buckets cannot prove first startup: a wiped same-name store with an old serial-1 policy must refuse. Compatible redeploy atomically appends serial previous+1 with exact previous digest and unchanged generationIdentityDigest, then advances active digest; same-current-pin restarts are idempotent. Lower/reused conflicting serial, missing predecessor or changed stable epoch refuses. This consumes the root's exact readonly release config; it introduces no new approval ceremony, cap or autonomous migration.

Physical new signing/transport checks the current active runtime release separately, including existing journal acquisition/transport CAS callbacks against the actual shared generation row. Do not cache current-release authority indefinitely or trust a permit's stored release string after an await. An old in-flight signer may archive its result under its original store/intent, but a superseded process cannot acquire new transport authority. A current compatible process can re-prove/recover an older same-generation original under the current release without changing that attempt's original release provenance, source hash, bytes or lifetime and without requesting another signature. Release advancement never makes an old-generation event eligible and cannot undo a physical send already admitted before advancement; preserve that exact original and reconcile it. Normal role retirement/quiescence remains part of the root's deployment procedure.

Generation mode is sticky in the actual stores: even when both environment policy references are absent, startup checks durable PG and reward FILE generation markers before custody factories. Either marked store cannot silently run inactive, be rebound as Mainnet, or have its epoch overwritten; absence of a required policy fails closed. Unmarked inactive deployments preserve current behavior. An active policy with either missing PG or reward FILE marker refuses, on serial 1 as well as later releases. Partial offline provisioning grants no runtime authority; resume only the same immutable binding before startup. Do not infer a new epoch or automatically re-provision merely because a flag/file/marker was removed.

Active generation startup refuses legacy source-fence/root-control opt-ins or bindings, and any selected QA/bootstrap mint in closedQaSourceMints. Do not initialize an empty QA metadata map and interpret it as permission to reacquire the old fixed-mint case. Keep the current closed/consumed packet immutable outside active state. Any future genuinely new typed QA ceremony needs its own separate reviewed authorization and existing caps; this plan does not create one. Inactive unit/native fixtures retain their existing behavior.

Native Linux validates owner/mode/parents, readonly mount, consistent opened-file identity and hash. Portable tests inject filesystem observations without claiming actual Linux proof.

**Interfaces produced:**

    validateDevnetGenerationSelection(env): boolean
    loadDevnetGenerationPolicy({env, fs}): GenerationPolicy | null
    initializeDevnetGeneration({policy, env, store, rewardStore, connection}):
      Promise<GenerationAdmission | null>
    getDevnetGenerationAdmission(): GenerationAdmission | null

Validate literal selection before loadServerEnvironment; validate resolved bindings afterward, before custody factories/workers. Freeze/brand the policy/admission privately. A lookalike object or changed environment cannot downgrade active mode.

Active policy requires the actual PostgreSQL adapter, not FILE application storage. Verify the current release's resolved connection hash and the generation's actual current_database/current_user/stable server identity; credential URL bytes are a release pin rather than stable epoch identity. Bind real reward repository identity and canonical path hash. Verify Devnet genesis, finalized current slot >= baseline.slot and the actual baseline block's hash. Retain existing reviewed program/deployment verification.

Add keyed buckets devnetGenerations, devnetGenerationLaunchPreparations and devnetGenerationSources to native ledger inventory/defaults. Bind immutable generation/storage identity and append-only release records in devnetGenerations. Existing incompatible generation or source rows refuse; initialization never truncates/imports anything. The reward FILE repository also retains its sticky generation binding; an absent/replaced FILE marker is not silently recreated on a later release.

    generation.inspectSource({source: SourceKey}): Promise<SourceIdentity>
    generation.requireSource({source: SourceKey, operation}): Promise<SourcePermit>
    generation.assertCurrent({permit, source: SourceKey, operation, state?}): Promise<void>
    generation.assertStoreBindings({store, rewardStore?}): void
    generation.filterLaunchRows(rows, mintOf, expectedKind): Promise<Array>
    generation.publicDescriptor(): {
      version: 1, cluster: "devnet", generationId, generationIdentityDigest,
      runtimeReleaseDigest, baselineSlot, sourceAdmission: "typed-native-source-v1"
    }
    assertGenerationLaunchSource({generation, mint, operation, expectedKind}):
      Promise<SourcePermit | null>
    assertGenerationTradeFeeSource({generation, quoteId, signature, operation,
      level?, recipient?}): Promise<SourcePermit | null>

The wrappers are no-ops only for null inactive admission. Use a small discriminated SourceKey union: `{kind:'protected-v3-launch'|'plain-pair-launch', mint}` or `{kind:'app-trade-fee', quoteId, signature}`. SourceIdentity binds generationId/generationIdentityDigest, its exact key, immutable native signature/slot, canonical native evidence hash and admission-row hash. Launch identity additionally binds creator and immutable launch-policy hash; trade-fee identity binds the entire frozen quote and verified fee event (Task 5). Caller JSON never supplies a branded identity. Runtime release provenance is recorded separately and does not change stable source hashes. After restart requireSource invokes the matching native verifier before caching. Cache key includes the complete immutable source/evidence hashes and actual store binding; PG/CAS changes invalidate it. Existing per-flow payout/program evidence remains independent.

Every direct mutation boundary also calls assertStoreBindings on its actual execution PG/FILE repositories before acquiring work. A source permit from the right database cannot authorize writing another store. Validate native adapter/reward repository identity using private brands, not filePath/databaseUrl labels supplied in JSON. Trusted derived schedule/bitmap adapters retain their original base-repository binding through a private adapter registration inside their constructor; they cannot self-certify an arbitrary path. The optional state argument to assertCurrent is only the state of that same bound store's transaction callback, never a request snapshot.

Compose core and both native adapters inside the trusted admission factory before freezing it; Task 2 supplies createGenerationLaunchAdmission({context}) and Task 5 supplies createGenerationTradeFeeAdmission({context}). context is an internal registry/RPC/policy capability, never a route parameter. Wave 0 may provide fail-closed unimplemented adapters until their tasks land; it must not substitute a public proof-brand constructor or an always-success verifier. Integrated admission is not deployable until both adapters pass.

Only protected-v3-launch sources receive protocol-vault/X/community/holder/Daily-budget/developer/agency authority. plain-pair-launch sources support their existing listing paths, not protected-v3 accounting. App-trade fee commissions and Daily app-fee scoring use app-trade-fee event identity regardless of whether the traded asset has any app launch row. No event permit can authorize a V3 vault mutation. operation and expectedKind come from a finite server-owned enum/call site, never the request.

Define LaunchOperation as collect, settle, fund, payout, buyback, agency, community, developer-release, reward-setup, reward-cycle, reward-expiry or reward-cleanup; its source must be protected-v3-launch. Plain-pair registration is separate and grants no such operation. Define TradeFeeOperation as referral-claim or daily-referral-score; referral-claim additionally binds the actual existing quoteId:level beneficiary/payment key. SourceOperation is only this union. Preparation operations metadata/router-initialize, registration-vault and a pre-event app-trade quote use separate brands and cannot be cast to SourceOperation. These classify epoch eligibility; they are not new monetary authorization or a substitute for existing action-specific checks.

- [ ] Write RED cases for inactive/Mainnet compatibility; malformed mixed activation before secret/store access; file/DB/FILE/build/baseline mismatches; conflicting native PG initialization; copied generation labels without native creation; source versus common-asset separation.
- [ ] RED then GREEN same-generation code/config release serial advance and restart preserving all source/claim/preparation/original hashes and baseline. Reject stale/conflicting release, absent predecessor, changed program/authority/storage/quarantine/baseline, lowered baseline, dropped policy on marked PG/FILE, missing marker even with old serial-1 policy and attempted QA rearm. An in-flight old-release signer archives but cannot send; current release resumes only byte-identical eligible same-generation originals.
- [ ] Run node --test tests/devnet-generation-policy.test.mjs tests/devnet-generation-admission.test.mjs and record actual failures.
- [ ] Implement policy, private API, registry and startup with the decisions above.
- [ ] Run portable tests and native PG two-connection CAS/rollback/restart cases. Require actual immutable binding, not only a memory-store fixture.
- [ ] Commit core-only source/tests and freeze the API before parallel work.

## Task 2: Unpublished mint preparation and native registration

**Files:** Launch/HTTP owner creates the two modules above; edits launch/metadata/cosign/client files. Create tests/devnet-generation-launch.test.mjs and tests/devnet-generation-launch-client.test.mjs.

    generation.prepareLaunch({
      mint, creator, kind, metadataStatementHash,
      mintIntentSignature, creatorAuthorization, serviceQuoteId?
    }): Promise<PreparationIdentity>
    generation.requireRouterInitialization({
      preparationId, messageBase64, walletSignedTransaction
    }): Promise<RouterInitializationPermit>
    generation.verifyNativeCreation({mint, signature, expectedKind}):
      Promise<{proof, creation: NativeCreationPermit}>
    generation.requireRegistrationSetup({creation, registrationIntentHash}):
      RegistrationSetupPermit
    generation.bindRegisteredSource(state, {creation, record, kind}): void

All permits/proofs are privately branded. Public preparation IDs locate immutable rows; they are not bearer authority. Canonical launch kinds are protected-v3-launch and plain-pair-launch throughout the new registry/API; map the existing route's protected/plain representation once inside the trusted adapter, not from arbitrary caller expectedKind.

**Preparation:** Canonical domain-separated statement includes literal Devnet/genesis, generationId, generationIdentityDigest, mint, creator, kind and metadataStatementHash. The generated mint key signs locally to prove possession without another wallet prompt. Keep existing creator/atomic metadata authorization. Pass a separate signGenerationIntent callback from launch-flow's retained mint keypair; do NOT reinterpret signMetadata, which currently selects atomic metadata behavior. Plain paired launcher supplies the same separate signature from its local mint key. A compatible code release does not invalidate this stable possession/preparation identity.

Before new metadata publication/symbol reservation or router signing, obtain one consistent finalized getMultipleAccountsInfoAndContext with minContextSlot >= baseline.slot: source mint, canonical Pump curve and exact policy/router/setup PDAs must be absent. Save the observation/signatures/intent under current generation. Resume only the same immutable preparation. Existing-account exceptions require that row's independently verified same-generation initializer/creation original, not arbitrary account presence.

The absence set contains PER-SOURCE derived addresses, not the already initialized global fee-router header/configuration or common asset accounts. Existing global program/router/authority verification remains required. After a retained separate initializer has landed, its exact native receipt and immutable account identity permit only continuation of that preparation; they do not admit an unrelated pre-existing mint.


The exception permits metadata/symbol preparation and exact reviewed router initialization ONLY. It never satisfies requireSource for collections/funding/payments/buyback/rewards.

Expose ONLY publicDescriptor() as generationAdmission in existing GET /api/v3-launch-config and GET /api/pair-launch/status. Do not expose storage pins, retired inventories or private file references. fee-readiness.js must preserve this descriptor in feeRouterState.v3FeeRouter; launch-submit.js compares the reviewed descriptor with the fresh readiness response before fresh signing, including the current runtime release. The plain paired launcher obtains it from its existing status response. The client helper builds the exact mint-possession statement from the stable generation fields and locally known mint/creator/metadata hash. This adds no new wallet prompt or unrestricted policy upload. Native creation already landed under an earlier compatible release may finish registration under the current release using its unchanged preparation/evidence; it needs no new creation signature. Inactive deployments omit the descriptor and keep existing request shapes; active mode refuses an old client that omits the required binding.

**Existing launch shapes:** Permit the separate initializer-only transaction against its retained preparation while source mint is absent. Preserve reviewLaunchRouterMessage authority-use/unit checks and verify exact derived policy/router/creator. Combined creation messages additionally bind canonical Pump create/atomic payload and mint/creator. Do not reject separate initialization merely because Pump create is in the next transaction.

In active mode cosign receives launch-executor's existing wallet-signed partial wire. Verify payer signature and equality to message bytes; no additional wallet prompt. Reserve one exact initializer message/lifetime before remote signing; archive authority output before HTTP acknowledgement, even if late. Same-message retries return archived output. Signer/ACK uncertainty cannot lease another message/blockhash. Do not call this partial wire a complete wallet+mint wire when local signatures are not yet added. Keep client exact-original journals.

**Creation:** verifyNativeCreation internally calls finalized verifyPumpLaunch and validates successful exact signature/mint/payer plus safe native slot > baseline. Supplied slot/blockTime/generation fields do not constitute proof. Retain every existing protected policy, agency revision, atomic authorization, quote/fee, reserve, escrow and developer-buy validation.

**Pre-registration setup:** Registration calls ensureVault before final row publication. After native creation and immutable registration policy verification, a RegistrationSetupPermit allows ONLY validation/initialization of that creation's reward vault. It is not a SourcePermit and grants no funding/cycle/payment. Requiring a registered launch there would deadlock new creation.

Atomically persist native slot/signature and generation binding on record plus devnetGenerationSources in the SAME store.update. Retry registration requires identical generation/mint/creation/policy and finishes the original. A retained post-baseline creation can finish after restart/lease expiry without creating or co-signing again; missing binding remains pending.

For /api/pair-launch/record bind native kind plain-pair-launch alongside state.pairLaunches, without fabricating a protected V3 launch.

Payer-only service/tier quotes precede mint creation: tag saved quotes with generationId/generationIdentityDigest and record their original runtime release separately; preserve current time/recipient/pricing checks. Quotes grant no source membership. Eventual preparation/registration uses the actual server-saved quote from this generation. A compatible release does not rewrite or renew its time bounds. Public pricing GET stays usable.

Add server/routes/launch-quotes.mjs to this track's edits for quote tagging. Preserve the existing client recovery draft and journal keys; store the descriptor/preparation identity with those drafts so refresh/restart resumes the same preparation instead of silently selecting the current generation for an older draft.

- [ ] RED cases: missing/old/equal slot; existing mint/curve/policy; forged mint possession; changed creator/generation/hash; changed wallet-signed message; combined and separate initializer; uncertain/late signer archive.
- [ ] RED full journeys: legacy creator metadata, atomic mint metadata, SOL protected creation, protected token-paired creation with separate developer buy, plain paired listing. Assert unchanged wallet-prompt count and common quote assets.
- [ ] Implement private wrapper, journal and browser/API propagation above.
- [ ] GREEN crash/resume cases after metadata, initializer signing, native creation and before atomic record/registry commit. No duplicate creation/funding and no detached source row after rollback.
- [ ] Run both new files and existing launch/cosign/atomic/metadata/pair/developer-buy suites; review and commit this track.

## Task 3: HTTP and internal-dispatch gates

**Files:** Launch/HTTP owner edits the exact handlers below. Create tests/devnet-generation-http.test.mjs. Coordinator passes the initialized private admission into dependencies.

| Existing branch/file | Hook |
| --- | --- |
| routes/launch-registration.mjs | Task 2 native creation + atomic record/source binding; same-receipt registration retry |
| routes/devnet-metadata.mjs, routes/launch-router-cosign.mjs, server/launch-router-cosign.mjs | Task 2 precreation-only gate before publication/custody; archive cosign before response |
| routes/pair-launch.mjs | Native post-baseline plain-pair-launch binding |
| routes/keeper-collection.mjs | Collect/reconcile/indexer mutation canonical body mint after auth; candidate source filtering |
| routes/v3-creator-settlement.mjs | External token and keeper settle body before jobs/custody |
| routes/v3-reward-funding.mjs | External category and keeper disburse body, including internal X dispatch |
| routes/v3-recipient-batch-claims.mjs | Public recipient and internal X-funding batches before automation/job/authority |
| routes/v3-category-batch-disbursement.mjs | Keeper batch canonical body mint before prepare |
| routes/v3-x-claims.mjs | Single and executeBatch before job/custody |
| routes/v3-x-batch-claim-jobs.mjs | Execute before job admission; status must remain observational |
| routes/paired-token-claims.mjs | Retain unconditional 503 execution gate; generation cannot enable incomplete journal |
| routes/v3-buyback.mjs | Individual/aggregate/onchain all require registered protected-v3-launch source; old/unknown/unregistered funded vault refuses |
| routes/airdrops.mjs | Prepare/prepare-qa require source; reserves/status/native receipt reads do not publish entitlement |
| routes/admin.mjs | Mint-scoped residual review/approval/transfer use same source gate; global admin policy is separate |
| routes/trade-financial-wakeup.mjs | POST wake uses admitted source; GET status remains read-only |

Paths above under routes/ mean server/routes/. Apply after ordinary auth/mint validation and before job/custody access. The outer createV3Routes wrapper is insufficient: it constructs direct internal funding handlers, and keeper body routes have no token-prefix URL.

Wire the same private dependency through server/routes/pairs.mjs to its pair-launch handler and through createV3Routes' internal constructors. Add these small composition edits to the Launch/HTTP owner; do not let a nested factory silently default to inactive mode when the process is active.

Keep isDeletedDevnetMint as an additional managed-launch source exclusion at its existing managed-source hooks; operator quarantine holds retired/closed SOURCE mints, not every referenced asset. Do not apply it as a blanket traded-asset filter to the independent app-trade-fee event adapter. Required registry membership/native baseline covers old chain identities not known to the denylist.

Historical receipt inspection can report historical evidence, but never creates a SourcePermit, new-generation entitlement or transport. A source-less onchain buyback response cannot authorize execution. A genuinely new registered protected source may use the existing onchain fallback only with the same source permit and all current native/budget proofs.

- [ ] RED table-driven tests exercise every external/body/internal branch with enabled flags and old/unknown mint; signer/prepare/job/scheduler/send sentinels remain zero and state unchanged.
- [ ] RED direct internal X funding tests bypass outer dispatcher; plain pair cannot satisfy protected-v3 requests.
- [ ] Implement per-handler hooks and precise authentication/errors.
- [ ] GREEN admitted-new-source tests, old funded unindexed vault with empty ledger, unchanged native historical reads and normal public pricing.
- [ ] Run new HTTP and affected route suites; review/commit this track.

## Task 4: Direct community, developer and agency boundaries

**Files:** Community/agency track owns the table. Create tests/devnet-generation-community.test.mjs, tests/devnet-generation-developer.test.mjs, tests/devnet-generation-agency.test.mjs.

| File / boundary | Behavior |
| --- | --- |
| community-delivery-runtime.mjs selection/tick | Only admitted source preparation/delivery; recheck before open/approve/leaf work |
| community-claim-service.mjs prepareFresh/prepare/openingInstruction/approvalInstruction/claimInstruction | Managed-source permit for mutation; prepared/recipient/archive proof reads remain observational; registration-vault setup permit cannot open/fund/approve a drop |
| community-auto-delivery.mjs direct open/deliver | No bypass of worker filter |
| community-execution-journal.mjs executeCommunityJournal | Before fresh acquisition/sign and immediately before physical transport; late archive first |
| community-approval-journal.mjs journalSnapshotApproval | Before app-owner/wallet signing and send |
| community-close-journal.mjs journalCommunityClose; community-drop-closer.mjs loop | Imported old drops cannot close/reclaim/transfer; native close proof remains inspectable |
| community-claim-index.mjs | Retained-manifest proof index grants no source authority |
| developer-auto-release.mjs; developer-release-journal.mjs executeDeveloperRelease | Candidate/pre-sign CAS/transport CAS; archive late bytes before refusal |
| scripts/run-agency-worker.mjs selection | General and buybacks-only cycles filter sources before post/milestone |
| agency-buyback-executor.mjs runAgencyMilestone | Before quote/price request/authority/journal |
| agency-promotion-executor.mjs runAgencyPromotion | Before external post queue and before billing |
| agency-execution-journal.mjs executeAgencyJournal | Direct fresh/rebroadcast boundary; proved receipt-only reconcile cannot fall through to send |

All filenames except scripts/ are under server/. Coordinator applies the matching background-maintenance.mjs selections and guarded auto-close. Do not add a blanket generation guard to native proof parsers. A name such as reconcileOnly permits historical reads only after its body is shown to perform no transport.

**Community source versus snapshot asset:** The public airdrop preparation route currently requires a verified V3 launch, its saved native reserve receipt and policy reservedTokens before invoking the generic factory. Preserve that managed-source journey: admitted launchMint may snapshot an existing RICH eligibilityMint. Genuine migration verification proves the Pump migrate_v2 plus canonical inner pool creation and native migration slot; it does not establish new funding authority. A fresh migration of an old reserve/drop must not rearm it, and QA-cutoff remains subject to the closed-case restriction.

The generic community factory can represent a standalone funded drop, but the current reserve verifier returns verified funding signature/balance without a durable typed funding-event slot/first-use admission contract. Do not invent a new budget grant from a deposit or migration signature. An independent future `community-funded-event` kind would need the existing authorized source/funder, exact native new funding transfer+slot, immutable drop namespace/first-use proof, allocation and genuine migration/snapshot binding before it could safely admit an older asset. That adapter is unsupported in this implementation; report that edge explicitly rather than imposing a universal asset-creation rule or granting it V3 vault authority. Native migration/snapshot/receipt inspection stays available.

- [ ] RED seed old drops/expired drops/signed attempts/developer and agency rows; zero sign/send/close/post. Direct primitives bypass route filters.
- [ ] RED fresh migration on an old funded reserve or consumed QA drop cannot create admission. GREEN admitted new managed launch with pre-existing eligibility asset and genuine migration; standalone unbranded funding labels refuse before sign while native historical proofs remain readable.
- [ ] RED deferred signer returns after source ineligibility; archival succeeds, transport does not. No row deletion/completion is used to satisfy the guard.
- [ ] Implement acquisition/physical checks with existing limits and native proof behavior unchanged for admitted sources.
- [ ] GREEN new source tests and existing module suites.
- [ ] Review/commit own files; give coordinator exact shared-worker selection changes.

## Task 5: Rewards, X funding, Daily, paired and app-trade sources

**Files:** Rewards/funding track owns the table and creates server/devnet-generation-trade-fee.mjs. Create tests/devnet-generation-rewards.test.mjs, tests/devnet-generation-prefunding.test.mjs, tests/devnet-generation-daily-paired.test.mjs, tests/devnet-generation-trade-referrals.test.mjs.

| server/ file / boundary | Hook |
| --- | --- |
| automatic-reward-chain.mjs | Mutating ensureVault, source-bound ensureReserve, ensureCycle, submitLeaf/submitLeaves, fundSolVault/fundTokenVault, expireCycle, cleanupReceipts |
| reward-funding-processor.mjs processPending | Source before request lock or every funding branch, including community reserve and prior funding-signature retry; propagate it to recordFundedPool/recordDirectFunded |
| x-wallet-chain-actions.mjs | Fresh executeWalletX and actual send/expiry/cleanup; historical inspection remains possible |
| x-wallet-prefund.mjs executeXWalletPrefunding | Before context/approval/setup acquisition and assertCurrent before phase sign/send |
| x-wallet-reward-transport.mjs | Existing sign/transport assertCurrent carries private permit; signed output archive precedes refusal |
| reward-payout-journal.mjs, reward-bitmap-journal.mjs, reward-expiry-journal.mjs | Direct fresh and same-original transport, including recovery; keep pure native proof reads |
| reward-scheduler.mjs | Filter BEFORE recoverSavedRewardPayouts/expireUnpayableCycles, then register/recordFundedPool/capture/commit/cycle/payment/cleanup |
| direct-reward-scheduler.mjs recordDirectFunded; reward-scheduler.mjs recordSnapshotAirdrop | Require actual owned managed-source provenance; fundingSignature/balanceDeltaVerified caller labels or an asset mint alone do not grant native generation admission |
| daily-bonus-queue.mjs | No imported old createdTimestamp creates new missing-window work |
| daily-bonus-index.mjs, daily-bonus-service.mjs, daily-bonus-payments.mjs | Each immutable managed source.mint before collection/settlement funding/cycle/payment; no silent reduced allocation of mixed historical snapshot |
| daily-bonus-referrals.mjs readBonusReferralTrades; daily-bonus.mjs evidence assembly | App-fee score rows require native app-trade-fee event membership, retaining complete quote receipt coverage outside registered-mint coverage; trade asset age is irrelevant |
| daily-bonus-paired-scan.mjs, daily-bonus-paired-worker.mjs, daily-bonus-paired-funding.mjs | Actual source before conversion/funding/schedule; asset is not source |
| v3-paired-token-worker.mjs selection/processLaunch | Before collect/settle/automation/convert/fund; manual paired payouts remain unavailable |
| app-trade-referral-service.mjs quote/record; app-trade-referral-backfill.mjs | Bind current-generation frozen quote before trade; record/backfill native event atomically with receipt after verifier, with unique signature/quote identity |
| app-trade-referral-claims.mjs prepare/execute/reconcile | Per quoteId:level event permit before claim signing and every actual send/rebroadcast; proof-only claims listing/reconciliation stays observational |

Do not indiscriminately guard automatic-reward-chain.requireReady: inspectLeaf/native proof readers also use it. Mutating methods receive exact source-bound permits; generic send cannot infer source from an asset or vault. Every source in a batch must pass before financial mutation. Missing membership is not zero entitlement.

Use an optional INTERNAL generationPermit option on ensureVault(mint, options), ensureCycle(plan, options) and the existing chain send options; inactive calls remain compatible. Active mutating methods resolve requireSource from their actual source argument when no permit is supplied. Only ensureVault accepts the Task 2 RegistrationSetupPermit alternative. Change the internal ensureReserve call to carry sourceMint/permit from ensureCycle; never authorize from the reserve asset alone. Physical send checks a private permit bound to that source and operation; HTTP cannot supply one. Preserve captured original store/intent capability for late archive callbacks even if current eligibility changes; do not redirect an archive to a new runtime path or require a newly eligible source to retain its bytes.

Coordinator updates holder selection in background-maintenance.mjs. x-funding-reconciler.mjs may publish exact existing native proof but cannot cause an old source to become a new active payout entitlement; test that boundary explicitly.

**Trade-fee source adapter:** Keep the existing native verifier as the proof authority. Its returned transaction.slot must be positive safe and strictly greater than baseline, with exact finalized status/signature agreement. It already verifies one real Pump/PumpSwap trade, immutable quote/policy/upline, trader signer, quote memo, exact same-transaction fee transfers, canonical token accounts and recipient balance deltas. Retain all those checks and current quote expiration/rate/amount constraints. No source-creation lookup is added for quote.mint or quoteMint, and no launch registration is required for an external coin.

    generation.bindTradeFeeSource({state, quoteId, verifiedReceipt}): SourceIdentity
    generation.requireTradeFeeSource({quoteId, signature,
      operation: 'referral-claim' | 'daily-referral-score', level?, recipient?}):
      Promise<SourcePermit>

bindTradeFeeSource is an internal adapter method, only called with the privately branded result of an adapter-owned call to verifyAppTradeReferralReceipt over the actual saved quote/signature. It is not an exported proof-brand constructor or a route API. The adapter validates the saved quote's stable generation binding and verifier output. In the SAME actual store.update as appTradeReferralReceipts, persist the source row and compare the unchanged saved quote; require uniqueness of native signature across quote IDs and one immutable event per quote. The existing record() early return for a stored finalized receipt must require matching native source membership before returning it as current authority; a copied finalized receipt cannot bypass the adapter. Source hash covers stable generation identity, complete frozen quote hash, native signature/slot, trader, side, asset/pool/quote denomination, exact full/treasury/referral raw fees, destinations, levels/upline and policy revision. Store original runtime release provenance separately. The existing verification/receipt contract remains the monetary authority; this adds epoch and identity admission.

Quote preparation before the trade is not event admission: tag the server-saved quote with stable generation identity under the current release, preserve its existing immutable policy/time bounds and normal user flow. Current-release checking occurs before fresh quote/claim acquisition and at physical signing/send. A compatible redeploy keeps a still-valid existing quote; it cannot extend expiration. Record and bounded native backfill may finish that same-generation quote under a compatible release, but cannot import an old quote/event by changing its generation label. An old signature/slot, missing native event or merely stored finalized flag refuses new payout/scoring even if recorded after baseline.

For referral-claim, bind level and recipient from that frozen quote and use the existing quoteId:level payment key. Each eligible level may have its own legitimate payment original; event dedupe must not suppress the other levels. Keep one active immutable original per payment attempt under the existing terminal/failed-history rules. Check the permit before signer and inside any actual reconcile rebroadcast branch, including recovery before fresh selection. Archiving a late signature and reading exact historical native proofs remain unconditional with the captured original store/intent; neither grants new transport. Current compatible release can recover an eligible older-release exact original without altering its source/evidence/lifetime or acquiring a second signature.

**Daily source split:** App trade receipts contribute referral ranking evidence only; readBonusReferralTrades already independently verifies the full frozen quote and fees. Require the event adapter there before scoring and preserve app-fee quote coverage for old external traded assets. Persist stable event identities into immutable snapshot evidence; no caller-provided coverage label creates membership. Daily budget allocations still originate from each managed V3 collection/settlement source (`collectionSignature`, `settlementSignature`, `mint`, exact allocation) and existing native funding proof. Require admitted managed source plus exact native downstream receipts; a new trade event does not authorize spending an old unregistered V3 vault. Ordinary native trading rows can remain scoring evidence under their existing complete coverage contract without becoming funding authority.

**Other unsupported event edges:** recordDirectFunded and recordSnapshotAirdrop currently accept funding identity/verified labels but do not themselves produce a private native generation source identity. For maintained V3-derived calls, including source-bound X batches and reward-funding-processor, propagate every actual managed-source permit rather than infer from payout mint. Mixed-source batches must retain all source identities. A standalone fresh funding event involving a pre-existing asset is not conceptually an old source, but needs a separately reviewed native funded-event adapter and its existing source/budget authorization. This plan neither grants such authority nor invents new limits; unsupported direct inputs fail before mutation in active mode. scripts/fund-reward-pool.mjs already throws as retired V2 before custody; retain that refusal rather than re-enabling its unreachable example calls. Keep plain historical proof reads usable and surface the unsupported journey honestly.

- [ ] RED imported prepared/distributing plans, old pending full wires and expired cycles cannot sign/send/reclaim, including scheduler recovery before the fresh loop.
- [ ] RED NEW source with old WSOL/USDC/RICH quote/eligibility/payout asset is valid; using that asset as an unregistered SOURCE refuses.
- [ ] RED then GREEN actual post-baseline app-fee trade on an existing external Pump/PumpSwap coin with no launch row; SOL and supported token fee cases, all eligible referral levels and Daily referral scoring remain valid. Duplicate signature across quotes, reused event/changed level beneficiary, equal/old/missing slot, copied receipt, changed quote/policy/upline/fee/destination and old quotes relabeled current all refuse without signing.
- [ ] RED then GREEN quote created before a compatible code release, exact event recording/backfill after it, partial paid levels plus pending original, and exact recovery after restart. Historical trade receipt verification remains available, but old events cannot enter new payout or Daily scoring. Assert old funded unregistered V3 vault remains denied even if the same asset has an admitted new trade event.
- [ ] RED mixed Daily evidence cannot silently drop an ineligible budget source; pre-existing external trade asset may contribute admitted app-fee scores without becoming a Daily funding source. Unsupported standalone direct/snapshot funding labels cannot create permits.
- [ ] RED signer/ACK late archival and historical inspectLeaf/receipt proof tests; read-only proofs grant no generation membership.
- [ ] Implement hooks without changing generic X denial, paired 503, native allocation or current caps.
- [ ] GREEN admitted holder/Daily/X journeys and mixed-source refusal before mutation; run existing funding/scheduler/bitmap/expiry/Daily/paired/app-trade suites and review/commit track.

## Task 6: Integration, native durability and release evidence

**Files:** Coordinator owns shared wiring/selections/security inventory and tests/devnet-generation-startup.test.mjs. Native policy/PG fixtures are separate; never publish private policy credentials/original bytes.

- [ ] In the new generation namespaces, root's fresh-store preparation seeds only initial immutable generation/release binding into actual PG and reward FILE; no sources, health, claims, schedules, derived agency progress or approvals. Preserve separately reviewed safe configuration seeding from the reset plan. Initialize every actual app/worker role against those exact bindings before custody. Unknown/missing binding refuses; preview no-custody stays unchanged.
- [ ] Native two-process compatible release CAS: only one next release wins; old process can archive but cannot sign/send after advancement; new process revalidates unchanged admitted source and exact pending original. Restart same release is idempotent. Missing policy/FILE marker, rollback pin, changed epoch/storage/program/authority or fresh serial-1 against existing state refuses without resets. Mainnet without generation markers/opt-in remains unchanged.
- [ ] Maintain a boundary inventory mapping every Task 3–5 physical mutation to a behavioral test, including direct imports/internal dispatch. Regex source wording is not sufficient evidence.
- [ ] Run new-user journeys from metadata through separate/atomic router, native creation, retryable registration, collection/settlement and each supported funding/payout. Incomplete paired execution stays explicitly incomplete.
- [ ] Prove first-coin bootstrap from an empty generation: workers may publish genuine no-work/native-global-deployment health without a seeded historical launch or financial send, and that real health can satisfy existing launch readiness. Never insert fake ready heartbeats or fabricate a launch merely to unlock the first creation.

- [ ] Native Linux/PG verifies actual policy mount/ownership, two-connection CAS, rollback/restart, archive acknowledgement and old-original transport refusal. Synthetic slot fixtures are not live acceptance.
- [ ] Freeze runtime/tests; preserve prior required tuples exactly, register new cases, then run full security plus focused portable/native suites, syntax/source budgets, CSS budget and both browser builds.
- [ ] Bind final revision/archive/module hashes and all role configuration references. Separate generation-isolation, preview availability and actual financial acceptance statuses; do not claim all flows complete.
- [ ] Commit reviewed source checkpoint. Root separately provisions policy/baseline, removes preview, admits custody/workers and conducts genuine Devnet acceptance under the existing authorization/caps.

## Self-review and handoff

Each Review Focus condition maps to explicit RED/GREEN tests. Interfaces and ownership cover unpublished preparation, separate initializer, pre-registration ensureVault, native slot persistence, typed trade events, Daily scoring/budget separation, internal body paths, recovery-before-loop, late archive, common assets and compatible same-generation releases. Existing typed QA/source guards remain additional constraints; none is reset or enlarged. Standalone unadapted funding/community edges are explicitly unsupported, not silently accepted or claimed flow-complete.

Wave 0 is reviewed before disjoint tracks start. Coordinator alone merges shared-worker changes and performs whole-diff review before operational use. This is a planning artifact, not an implemented or tested admission gate.

No runtime/test source, PG/FILE ledger, container or chain state was changed while authoring this plan.
