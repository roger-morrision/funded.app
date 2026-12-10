# Separate Mainnet buyback price service — staged operating contract

This package implements a separate independent-price backend and a public check/start command. It does **not** enable the generic Devnet signers, the application operator, Mainnet launch/registration, full buyback execution, or any on-chain activation. The actual committed Mainnet release remains unadmitted, with null ProgramData/release admission. No actual Mainnet key, RPC, signature, configuration or deployment was used here.

## Identity and review sequence without self-reference

1. The selected contract artifact is independently admitted through the normal release process: exact ELF/source, genuine deployed ProgramData, upgrade authority, assets and typed economic policy. That owner-approved record is **committed and baked into the service image** as `config/mainnet-program-release.json`. The current unadmitted record cannot be replaced by environment flags, a runtime-only record or a caller-supplied release argument.
2. Commit the runtime code and the committed contract/economic admission record, then build the immutable service image. Call its real build revision **R**, its image digest **I**, and its canonical runtime import-closure digest **G**. R may differ from the unchanged contract artifact source revision. Never label a new image as source55 to satisfy a contract-source equality check.
3. Independently review that exact runtime R/I/G. A separate **runtime-only** public record contains `status`, `sourceRevision`, `imageId`, `graphSha256`, `reviewer`, `reference`, `policySha256`, and `contractReleaseHash`. It contains no replacement release, program, ProgramData, economic policy, or activation permission. Its exact SHA is bound into the separate operational admission.
4. Supply that record at `bindings.runtimeReviewFile`, root-owned mode0444 through a read-only mount. Supply a separate root-owned mode0444 host-attested runtime identity at `bindings.runtimeIdentityFile`: `{schemaVersion:1,sourceRevision:R,imageId:I,graphSha256:G}`. The host/deployer must authenticate the real image/build before issuing this public attestation. It is not an arbitrary environment assertion.
5. The runtime independently hashes its actual literal-import closure, including the check/start script, package.json and package-lock.json. Canonical LF bytes and binary path sorting make Windows/Linux results stable. The committed release JSON is data, excluded from G but separately bound by the exact baked `releaseHash`; do not mount a replacement full release JSON over the image. The public runtime record is created after I is known, so no future commit/image hash is embedded in the code it describes.

The runtime reads the actual committed economic release gate **before** even opening the external runtime-only record, and before all RPC/auth/custody references. A runtime-only record cannot admit the current null/unreviewed release. Installed dependency/image provenance is part of I and the independent runtime review; a matching source graph is not a claim of dependency or physical-image attestation by itself.

## Public and private configuration

`deployment` binds runtimeSourceRevision, exact committed releaseHash, runtimeReviewSha256, the distinct committed `buybackPriceSignerPolicy`, opaque reference names, private loopback listener, mode, latest externally retained restoreWitnessSha256 and exact operational activation digest. The policy must be committed and independently hash-reviewed as `buybackPriceSignerPolicy` plus `independentReview.buybackPriceSignerPolicySha256`. The narrower conversion policy is not reused to authorize buybacks. Maximum bounds remain2SOL per day and1SOL per order; a reviewed policy may be stricter.

`bindings` maps seven distinct canonical absolute files: RPC, authentication, custody, original journal, restore witness, public runtime identity and public runtime-only review. Paths and listener are included in operational admission. No private values belong in the public records. Custody is a dedicated Linux role file, canonical/nonsymlink/single-link, owned by the runtime UID, mode0400; it is loaded lazily only after genuine program/role/context, complete canonical instruction/market/simulation review and durable reservation. The offline upgrade-owner key and application operator key never enter this process.

## Commands and their scope

From the canonical repository/image layout:

```text
node scripts/mainnet-buyback-price-service.mjs
node scripts/mainnet-buyback-price-service.mjs --check --deployment /run/config/price-deployment.json --bindings /run/config/price-bindings.json
```

Default prints offline usage without reading records. `--check` verifies public deployment/committed review/runtime-only record/host identity/code graph only. It never opens RPC/auth/key/journal/witness references, starts a listener, or performs RPC. A successful check explicitly reports `signingEnabled:false`, `rpcPerformed:false` and `journalWitnessVerified:false`.

After separate exact operational admission, explicit `--start` additionally requires `FUNDED_MAINNET_BUYBACK_PRICE_RUNTIME_GO` equal to `mainnetBuybackAdmissionDigest({deployment,bindings})`, and the real `FUNDED_BUILD_ID` must match R. This extra GO cannot admit a release or widen policy. Startup then independently verifies Mainnet genesis and full finalized ProgramData/loader/upgrade authority/router/operator/guardian/price activation/assets/revision, and the provisioned journal/witness before any key access. It performs no on-chain configuration, activation or transaction broadcast.

```text
node scripts/mainnet-buyback-price-service.mjs --start --deployment /run/config/price-deployment.json --bindings /run/config/price-bindings.json
```

`mode:'signing'` refuses a paused protocol. Separately approved `mode:'reconcile-only'` can inspect/reconcile originals while paused, creates no custody resolver, and refuses signing. Mode belongs in operational approval but not in the original economic journal identity; switching to recovery does not rewrite original wires or their policy. Program/authority/guardian/asset rotation remains quarantined, not automatically rebound.

## Network topology

The listener binds **127.0.0.1 only**. A localhost-only listener inside one container is not reachable by another app container. Use either an explicitly reviewed shared network namespace, preserving separate files/UIDs, or a separately reviewed authenticating TLS proxy **in the same namespace as this listener**. Other app containers reach that proxy over the private network. Bind the actual proxy endpoint/certificate/authentication/route/body/timeouts and client configuration in the operational deployment review; no proxy or cross-container reachability is supplied by this package. Do not silently change the price listener to0.0.0.0 or publish it publicly.

The service supports authenticated bounded POST `/sign` and `/reconcile`, and a public-information `/health`. It serializes operations, uses the fixed real canonical buyback reviewer, and checks fresh lifetime/35s review age plus own-coin observation -5…60s immediately after awaited work and before signing. No HTTP caller can supply a review function, RPC, market price, custody binding or replacement policy. A price signature is durably recorded before acknowledgement; if a post-sign deadline fails, the signature remains archived and no acknowledgement is returned.

## Provisioned journal and restore witness

No startup path creates or guesses an empty financial journal. First provisioning is a separate owner-reviewed metadata action, permitted only for an authentically fresh unused role/context with no prior originals. Existing/unknown history requires its actual original journal and latest externally retained witness; do not manufacture zero state or rewrite fields.

The static `mainnetBuybackContextHash` binds economic release, runtime record, selected roles, references and listener. It excludes dynamic witness/operational-mode data, so initial provisioning and later recovery have no hash cycle. A genuinely fresh provisioned file has `{schemaVersion:1,contextHash,sequence:0,attempts:{}}`; a restored file preserves every real attempt. The witness binds contextHash, sequence and the **exact journal bytes**. Its current digest must be retained independently of the restored file set and supplied in operational admission.

Journal and witness advance/fsync before acknowledgement. Any corrupt/missing/changed/partial publication or owned-lock mismatch fails closed. One process owns the journal lock; no generic unlock or automatic stale-lock removal is provided. Exact unsigned messages, role signatures and supplied full signed originals are retained; full signed originals are saved before awaiting reconciliation. Unknown/reserved/signed debits stay charged across rolling-day cutoffs and block the same vault. They are never dropped because time passed.

Restart requires the latest independently retained witness digest and separate exact operational approval. A coherent old journal+witness pair fails against that retained latest digest. **Local files cannot establish their own freshness if their independent anchor/approval is also rolled back**; that is the same explicit external-freshness boundary as the existing conversion restore model. Keep the witness outside the journal restore set and retain its latest digest independently. Same-host backup acceptance does not turn a restored old witness into current evidence.

Only exact cryptographic original/finality/receipt/native-debit evidence or unchanged-context finalized blockhash expiry plus absent receipt can resolve exposure. Finalized failures retain their exact status/error, signed original, network fee and payer delta. Expiry/absence may resolve the **price exposure**, but is never relabelled as an unlanded transaction or proof that the authority paid no fee. These checks are not the14-case Mainnet acceptance certificate.

## Verification and integration paths

Promote server files from this package and `scripts/mainnet-buyback-price-service.mjs` to their canonical paths. Promote tests from `canonical/tests/security/` and `canonical/tests/native-linux/`, not the staging-harness copies. Canonical CI tests read actual canonical modules; they use self-contained fabricated public banks and ephemeral test keys, not `.secrets`, historical captures or environment-gated ELF paths. The test loader supplies fabricated committed JSON data only while retaining the real release validator, fixed canonical instruction reviewer and actual crypto; no production approval callback is added.

Windows canonical command: `node --test tests/security/mainnet-buyback-price-runtime.test.mjs tests/security/mainnet-signing-readiness.test.mjs`.

Native Linux tests are separate explicit targets: run `tests/native-linux/mainnet-buyback-price-custody.test.mjs` as the role UID1000, and `tests/native-linux/mainnet-buyback-runtime-identity.test.mjs` as UID0 with a public test attestation only. They assert Linux and must not be counted as passing on Windows. The retained local Docker checks used an immutable Node24 dependency image, networknone/read-only/capdropALL/no-new-privileges/private tmpfs, not the production55 image or a live Mainnet role.

Coverage is canonical configured-AMM review, tampering, role/hash/genesis mismatch, durable originals, unknowns, restart/rollback, paused reconciliation, failed-status preservation, own-coin freshness boundary, HTTP auth/single-flight, close ordering, public checker, and Linux custody permissions. The own-coin freshness regression is a post-review boundary unit, not full own-coin market/activation proof. Actual Mainnet economic/physical runtime admission, proxy/custody provisioning, independent live signing, authority transport, both venue journeys and all14 financial cases remain unverified. Mainnet launch/registration remains the next separate task; do not port Devnet-only `atomic_launch_v1` into an ELF that excludes it.
