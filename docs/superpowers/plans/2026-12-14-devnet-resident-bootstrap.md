# Devnet Resident Bootstrap Implementation Plan

> **For agentic workers:** REQUIRED SUB-SKILL: Use superpowers:executing-plans to implement this plan task-by-task. Root owns resident signer service/client integration; this implementer owns only core policy/admission/bootstrap and tests.

**Goal:** Initialize a distinct keyless resident admission using the same stable generation and compatible current runtime release, without relaxing app/preview secret restrictions or issuing financial permits.

**Architecture:** An optional root-pinned resident configuration hash extends runtimeRelease, leaving generationIdentityDigest unchanged. A fixed resident wrapper validates literal Devnet selection, actual readonly loaded policy, actual owned PG/FILE markers, native deployment/baseline and already-current release before returning an opaque resident owner. It cannot seed markers, advance the active release, load keys or manufacture SourcePermits.

**Tech Stack:** Existing Node modules, PostgreSQL/FILE ownership registries and native generation verifier; no new dependency.

**Spec:** Root task and [global custody producer plan](2026-12-14-global-custody-native-producer.md), with [generation plan](2026-12-14-devnet-generation-admission.md). Frozen provenance v2 packet remains immutable during this task.

## Constraints and file ownership

- Core edits: devnet-generation-policy.mjs, devnet-generation-registry.mjs, devnet-generation-admission.mjs and new devnet-generation-resident.mjs; focused portable/native tests and test helpers only.
- No edits to signer-service.mjs or remote-signer.mjs (root ownership), other physical workers, HTTP gates or security inventory.
- App initializeDevnetGeneration, environment loader and restrictive preview helper keep their current mode/key restrictions. A resident flag is only a stricter selector and never substitutes for actual root-loaded policy or an owned store.
- No local/live keys, secret-file reads, signer calls, financial SourcePermit issuance, SSH, deploy or live operations. Disposable native network-none fixture operations only.

## Task 1: compatible component pin and restrictive selector

- [ ] Write portable RED tests for optional residentConfigurationSha256 in exact runtimeRelease: stable generation digest unchanged; current release digest changes; malformed/unknown pins refuse.
- [ ] Add optional residentConfigurationSha256 (64 hex). App effective configuration still compares only configurationSha256; separate resident assertion compares the exact existing effective-configuration digest to the resident pin.
- [ ] Add fixed resident selection requiring FUNDED_DEVNET_GENERATION_RESIDENT=true, literal both Devnet clusters, existing strict policy path/hash, FUNDED_SKIP_LOCAL_ENV=true and no preview mode. Reject missing policy/partial opt-in/injection/local key values before caller getters or any file/store access.
- [ ] Preserve app/preview prohibition on signer handles/key references. Resident bootstrap may carry root-pinned references but rejects inline financial private-key values; it never opens any reference. Root later owns lazy key loading after a real phase permit.

## Task 2: actual keyless resident owner

- [ ] Write native RED cases: actual PG/FILE bootstrap without keys; missing markers refuse with no writes; fake JSON/context/store refuses; resident cannot append release or provision; different component pin/config fails; app owner cannot be relabeled resident; current source checks bind exact owner and release.
- [ ] Refactor registry context verification to select component through a private resident bootstrap identity, never a caller component string/callback. Current release/state checks choose the captured component's exact config assertion.
- [ ] Keep common native source APIs internal to a verified generation owner. Resident factory uses actual native verification and an already-current registry release; it does not call release admission CAS. Its descriptor explicitly reports financialAdmission:false and signingAllowed:false.
- [ ] Expose a deny-only resident owner validator and exact current/store assertions for root service integration. Native custody-sign SourcePermit request/validation remains unsupported; a custody journal invocation ticket alone grants nothing.

## Task 3: regression and frozen handoff

- [ ] Run focused portable, existing inactive app/preview/secret-loader regressions, actual PG compatible release/native tests and a fresh-process readback where relevant.
- [ ] Freeze owned source/test hashes, native snapshot and exact portable case inventory in a new resident-only packet; preserve all prior v1/v2 artifacts.
- [ ] Send root exact wrapper interfaces and remaining closed custody-sign scope (reservationId, quoteHash, signerPublicKey, family, native sources, intent/message hashes and adapter-owned economic phase). Do not claim financial activation or full journey completion.

## Implemented keyless checkpoint

`initializeDevnetGenerationResident(options)` accepts only own data dependencies `{env,policy?,store,rewardStore,connection}`. It rejects callbacks/accessors, inherited environment configuration, nonenumerable references and inline financial key names before reading those values. Key/reference paths are ordinary hash-pinned strings; no reference is opened. `requireDevnetGenerationResident(owner)` returns `{generation,policy,store,rewardStore}` only for its opaque owner. The owner exposes `assertCurrent`, `assertStoreBindings` and a financial/sign/transport-false public descriptor. It does not replace the global API admission; the resident service must pass its actual generation explicitly.

Registry verification captures a private resident bootstrap identity, checks exact component configuration before/after awaits and refuses marker provisioning or release admission through that identity, including inherited-token attempts. Acknowledged read-only marker observations also latch the actual PG factory's stricter precommit durability checks; this is restrictive and grants no mutation/signing authority.

The local checkpoint passed six new portable cases, eight new actual PG/FILE/native resident cases, and the existing baseline (91 focused portable and 42 native total). Actual PG restart/fresh Node readbacks repeat the two generation/source persistence cases; they are not end-to-end resident signing acceptance. All SourcePermit/setup/router issuance remains closed, no keys were loaded, and root-owned signer-service/client integration remains separate. No live operations or deployment occurred.

## Independent review corrections, resident v2

The original frozen checkpoint had two confirmed Important defects. An object-valued reference could execute conversion hooks during hashing, and an unrelated enumerable getter could execute before namespace filtering. Separately, current-release validation read the FILE marker before the PostgreSQL acknowledgement and did not re-read its contents afterward. All three actual-PG independent probes failed their expected-refusal assertions before correction; the original artifacts remain unchanged.

Environment selection and hashing now first inspect every own descriptor, requiring enumerable primitive string/undefined data and rejecting symbols, inherited custom prototypes, hidden fields and accessors without reading their values. Configuration names outside the hash namespace cannot execute hooks. Existing valid string-only configurations retain their exact digest. The shared app/resident current-release check re-reads the exact FILE marker after PostgreSQL acknowledgement; this detects the tested concurrent removal/change and does not claim atomicity across PG and FILE.

This correction checkpoint includes the separately authorized exact public price-policy reference pair `PRICE_SIGNER_CONFIG_FILE`/`PRICE_SIGNER_CONFIG_SHA256` in the digest and resident validation. Existing configurations lacking both retain their prior digest. It includes no agency native adapter, public price-policy loader, financial permit, signer, transport, activation or deployment acceptance.
