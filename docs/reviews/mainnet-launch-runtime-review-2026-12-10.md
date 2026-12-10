# Independent review: disabled Mainnet Standard launch package

Reviewed frozen manifest SHA256 `9d63fd01858e929d93e4c23fe33329aa37f1508fce5746142aa41251b4b1201a`, source basis `151900589f079a80df090bf01d23d0a054b4e47d`. All 13 mapped file SHA256 values and byte lengths independently matched. Runtime/test copies used for portable verification also matched all 12 applicable mappings. No mapped or canonical source was edited.

## Findings

No actionable defect found in the reviewed disabled package. This is a source/portable-test review, not Mainnet operational, deployment, custody, database, signing or financial admission.

## Boundaries verified

- `server/mainnet-launch-admission.mjs:7-16`: actual committed reviewed release is required, separately committed typed launch-policy hash is checked, and exact operational activation binds runtime source, release and policy. Allowed operations are preparation and registration; actual unadmitted defaults reject before references/RPC. Request-supplied release fields do not replace committed review.
- `server/mainnet-launch-postgres.mjs:3-15`: closure-owned WeakMap brand, owned pg.Pool, no caller labels/injected store admission, provisioned-schema requirement, maintained actual ledger/assets repositories. Each repository transaction checks synchronous_commit/fsync/full_page_writes on its own connection at BEGIN and before COMMIT. COMMIT result must be acknowledged; transaction query/COMMIT uncertainty poisons the adapter. Signed/proposal originals cannot be replaced/deleted; terminal finality cannot be relabelled.
- `server/mainnet-launch-preparation.mjs:9-20`: strict Standard/native request subset; no developer buy, promotion, paired quote mint or linked SOL allocation. Actual SDK produces complete unsigned message; fresh program/role/configuration/metadata/quote/symbol evidence, warmed LUTs, message fee, full simulation, exact reserve custody, creator/operator debit and floor checks precede output. Actual compiled signer order is exposed. Original lifetime begins before awaited work; no fresh lifetime is granted afterward.
- `server/mainnet-launch-instructions.mjs:7-17`: actual Pump SDK create+reserve-buy instructions, agency initialization, optional reward-vault initialization, canonical reserve funding, exact service fee/memo and semantic-intent memo. One v0 packet must fit 1232 bytes; no split or arbitrary extra instruction interface. Operator signature is required only for vault initialization.
- `server/mainnet-launch-preparation.mjs:6,22`: same-process proposal seal and body digest precede durable save. Reconstruction binds terms, semantic context, service quote, metadata, memo, saved instructions, LUT resolution, lifetime and exact serialized unsigned message. Save refuses replacement and performs post-COMMIT expiry/admission checks.
- `server/mainnet-launch-registration.mjs:5-15`: exact signed wire must reproduce the saved unsigned message and every required signature must cryptographically verify. Signed-original retention commits/readbacks before archive acknowledgement. Archive ACK explicitly sets transportAllowed:false and financialAdmission:false, performs no RPC, and can retain a late exact original without renewing its lifetime.
- `server/mainnet-launch-registration.mjs:16-30`: registration reuses only that original, checks actual finalized transaction/status/message/signatures and saved LUT resolution, original native and token economics, original Pump creation event and reserve funding, exact metadata/service fee, and fresh current program/custody. Failed and unavailable originals remain retained; failure cannot become success. Original event supply remains distinct from later current supply. Registration/original-finality and common launch projection are updated in one actual repository transaction; exact replay returns the existing record.
- Namespaced rows use `__funded_mainnet_launch_originals_v1__:` in communityExecutions, separate from community payout keys. The adapter privately projects them as mainnetLaunchIntents and checks unrelated ledger buckets unchanged. Normal public launch records do not include signed originals or proposal internals. Native test source specifically exercises ordinary community reservation/retirement/delivery against these rows.
- Source modules contain no private-key acquisition, signer, send, transport, deployment or activation interface. Existing canonical Mainnet403/runtime guards are outside the six new standalone modules and unchanged by this mapping.

References above are canonical target paths in the mapping; reviewed bytes are under `tmp/mainnet-launch-work-20261210/server/` at the same line numbers.

## Independent verification

Executed only these four portable tests in the existing isolated public source tree after checking exact runtime/test hashes:

`node --test tests/security/mainnet-launch-admission.test.mjs tests/security/mainnet-launch-instructions.test.mjs tests/security/mainnet-launch-preparation.test.mjs tests/security/mainnet-launch-registration.test.mjs`

Result: 15 passed, 0 failed, 0 skipped; process exit0. Fixture inspection preceded execution: public deterministic TEST keys; mocked SDK global/RPC/fetch; unknown fetch URLs reject; transport methods throw. No PostgreSQL factory is called on the admitted portable paths; fake labelled stores refuse persistence. The actual default unadmitted release is tested before forbidden references.

Retained log: `tmp/mainnet-launch-review-qa-isolation-20261210-portable.log`, SHA256 `928abfd655ceb73208887bc47f7155215ee88c6357bdafc4f5c4c3d1cde889de`.

The producer's 47 portable /16 real-PG results were inspected as reported evidence, not re-certified as my own run. Actual PG suite source was reviewed for owned Pool transaction use, real-COMMIT then injected lost-ACK, durable setting failures, rollback, expiry, retention and namespace/projection coverage. I did not run/query/stop PG, containers or cleanup because the disposable container is shared with another synthetic database task.

## Remaining limits

Actual committed launch admission remains false. No source integration, routes, wallet handoff, external signature collection or transport is admitted by this review. Selected live DB identity/restore freshness/storage/backups and any custody/signature ceremony require separate future operational admission. Synthetic account banks and SDK/crypto checks do not establish a live finalized launch, real network fee/custody proof or Mainnet compatibility acceptance.

No RPC, Mainnet/Devnet action, network request, key access, lease, container modification, build, commit or deployment was performed. Notes/logs only were created in unique tmp review paths.
