# Devnet PostgreSQL Isolation Implementation Plan

> **For agentic workers:** REQUIRED SUB-SKILL: Use superpowers:executing-plans to implement this plan task-by-task. Core owns policy/schema/factory/bootstrap and fixture; financial_review owns private repositories/journal/SQL attacks; Root owns fixed HTTP clients/services and relation-bound wallet proof. No shared-file edits without coordination.

**Goal:** Prevent an app SQL credential from creating financial source authority or removing an unknown custody original, before any financial SourcePermit can be issued.

**Architecture:** Strict policy version3/isolation version2 pins separate app, custody-writer and operator provisioning login roles in the same actual database/server. An operator-owned NOLOGIN role owns the database, schemas, sealed records and custody tables; runtime roles have only explicit DML/read permissions. The app sees fixed sanitized projections and sends typed requests to a resident fixed producer. The resident first validates actual public policy/native context/current markers through the app reader, then privately loads a separately pinned database credential and validates the actual writer role/catalog. Runtime never creates schema, markers or release history.

**Tech Stack:** Existing Node/pg private ownership registries and PostgreSQL17; no dependency, second database or dual write.

**Spec:** Root scope lock and [global custody plan](2026-12-14-global-custody-native-producer.md). This supersedes unsafe app-owned SQL authority; all frozen v1/v2 artifacts remain unchanged.

## Fixed policy and credential contract

- New policy `version:3`; generation identity, baseline, public deployment/economics and quarantine retain their existing meaning.
- `generation.storage` keeps `databaseName`, `databaseRole` (APP role), `databaseServerIdentitySha256`, `rewardFilePathSha256` and adds exact `isolation:{version:2,ownerRole,appRole,custodyWriterRole,provisionerRole,schema:'funded_private'}`. All four roles differ; appRole equals databaseRole. The provisioner is a separate privileged LOGIN; it is never a runtime credential. These names/ownership contract belong to the immutable epoch, not a release flag.
- `runtimeRelease` retains app `databaseUrlSha256` and separate `residentConfigurationSha256`; current isolation version2 additionally requires `custodyDatabaseUrlSha256` and `operatorConfigurationSha256`. A credential rotation can append a compatible reviewed release; it does not change the epoch, baseline or records.
- Resident-only exact references: `FUNDED_CUSTODY_DATABASE_URL_FILE` and `FUNDED_CUSTODY_DATABASE_URL_SHA256`. Both are primitive DATA strings included in the resident configuration digest. The file contains one canonical UTF8 PostgreSQL URL plus one LF, bounded4096bytes, root-owned mode0400 regular/nlink1/nonsymlink on an actual readonly mount with canonical nonwritable parents. Exact raw bytes and parsed URL hashes must match their pins. No URL/password is returned in a descriptor or logged.
- App selection refuses these writer references before any file read. Ordinary resident initialization remains keyless. The additional fixed initializer `initializeDevnetGenerationCustodyResident({resident})` accepts only the actual opaque initialized resident owner, rechecks its current release/native/store context, then loads that fixed private reference. No caller URL, pool, role label, callback or policy JSON creates a writer.
- Writer and reader use the same database/server and FILE marker. Source/financial identity validators bind the exact actual primary writer store; reader aliases can never become writers. The writer's public store descriptor omits connection credentials.
- Policy version2 supports its explicitly configured readonly PostgreSQL history reader and readonly admission against matching historical markers. It cannot prepare/bind new source authority, bootstrap a custody writer, provision, or advance releases.
- Legacy policy version3/isolation version1 compatibility is narrower: policy parsing, `readDevnetGenerationMarker()` and ordinary public-row history only. Initialized generation admission and private sealed source/proof reads are unsupported for that legacy version; they must not be described as working compatibility. No writer/history role restoration is intended. Current positive engineering cases use the actual four-role current fixture; frozen prior snapshots remain historical evidence.

## SQL ownership and tables

The privileged provisioning login/credential and pinned database exist before the operator CLI. The CLI creates/verifies the three nonprivileged owner/app/writer roles and fresh schema explicitly; runtime v3 `ensureReady` only validates and never invokes `migrate`.

| Object | Owner | App role | Custody writer |
| --- | --- | --- | --- |
| database, public schema, funded_private schema, tables/views/functions | pinned NOLOGIN owner | CONNECT/neededUSAGE, noCREATE/TEMP/ownership | CONNECT/neededUSAGE, noCREATE/TEMP/ownership |
| public ordinary app tables | owner | existing scoped app DML, noDDL/TRUNCATE | fixed producer's required app projection DML only |
| funded_private.generation_registry | owner | sanitized readonly marker/release view | SELECT only; operator alone provisions/appends release |
| funded_private.sealed_entities | owner | fixed readonly projection only | SELECT, INSERT only |
| funded_private.paired_claim_journal | owner | fixed redacted history view only | SELECT, INSERT, UPDATE with immutable/monotonic SQL guard |
| funded_private.custody_reservations | owner | fixed redacted history view only | SELECT, INSERT, UPDATE with immutable/monotonic SQL guard |
| funded_private.custody_reservation_aliases | owner | no raw access | SELECT, INSERT only |

`sealed_entities(bucket,entity_key,payload)` has a fixed protected-bucket CHECK and primary key. Initial protected buckets are `devnetGenerationLaunchPreparations`, `devnetGenerationSources`, `appTradeReferralQuotes`, `appTradeReferralReceipts`, `referralCodes`, `referralWallets`, `referralAttributions`, and `custodyMonetaryCaptures` (last is reserved and cannot be populated until its fixed producer is reviewed). Generation markers/releases live separately in `generation_registry`; logical reads project them as `devnetGenerations`. Public `state_entities` has a CHECK forbidding every protected bucket including the generation registry alias, so ordinary SQL cannot shadow the protected state.

Root additionally approved exact private INSERT-only `walletAttributionChallenges` and `walletAttributionRedemptions`; raw wallet proofs/nonce redemptions never enter app projections. The actual wallet identity repository writes code/inverse-wallet/first-touch/redemption atomically with DB time and the fixed relation-bound crypto verifier. App identity configuration uses only `FUNDED_WALLET_IDENTITY_URL` and `FUNDED_WALLET_IDENTITY_TOKEN_FILE`; these are distinct from all monetary peer credentials. Public reset-preview POST remains503 even though private client/service integration is testable.

Raw source/quote provenance and monetary capture rows are resident-only. App projections use explicit allowed fields; custody history exposes IDs, public roles, status, signature and public receipt summary, never full/partial wire, signature contributions, invocation authorization, raw payload or credential. Projection changes are versioned static schema changes. App readonly generation APIs that require unavailable private evidence fail truthfully until the resident endpoint is integrated; a projection is not a capability.

No runtime receives DELETE, TRUNCATE, REFERENCES, TRIGGER, DDL or grant options on protected objects. SQL guards preserve existing immutable custody identity/request/quote/original/contributions/invocations/aliases/terminal fields and enforce monotonic revision/transport transitions. The private JS transition brands and native verification remain additional mandatory checks; SQL privilege is not native authority.

## Actual catalog checks

- Require actual `session_user=current_user` equal the appropriate pinned app/writer role; check same database and actual system identifier hash.
- Both runtime roles must be LOGIN, NOINHERIT, NOSUPERUSER, NOCREATEDB, NOCREATEROLE, NOREPLICATION, NOBYPASSRLS, with no direct or indirect membership/SET/ADMIN paths and no database/schema/table/function ownership.
- Check effective privileges, including PUBLIC grants: no database CREATE/TEMP, no CREATE on non-system schemas, no protected DML/read leaks for app, no unwanted writer DML/DDL/grant options. No pg_read_server_files/pg_write_server_files/pg_execute_server_program/pg_signal_backend or equivalent inherited path.
- Check actual relation namespace/kind/owner, columns/constraints, fixed views and fixed guard function definitions, ACLs and trigger attachment/enabled state against the maintained versioned SQL contract. A caller schema label/hash is not evidence.
- Use fully schema-qualified protected queries. Do not use SET ROLE, writable search paths or SECURITY DEFINER mutators. Pin safe search path and disallow runtime temporary-object creation.
- Recheck isolation at current-owner admission, repository transaction start and pre-COMMIT, and before/after native boundary awaits. Permission drift seals/refuses the owner; it does not initialize or repair SQL state.

The PostgreSQL17 [role-membership rules](https://www.postgresql.org/docs/17/role-membership.html) distinguish SET/INHERIT/ADMIN, and [row security](https://www.postgresql.org/docs/17/ddl-rowsecurity.html) does not restrict TRUNCATE. Dedicated ownership and effective privilege checks are used here.

## Private factory/repository interface

- Keep actual ownership in postgres-store's private WeakMap; no public register-brand or pool getter.
- Add a private fixed writer-bootstrap path consumed only by the opaque resident initializer. It constructs the actual writer pool after credential verification and returns the actual owned store only after native/catalog/current-marker validation.
- `requireOwnedCustodyReservationRepository(store)` and paired resolver synchronously refuse app/read-only stores; official aliases preserve their original role. No uninitialized private repository is returned as a writer.
- Financial owner repositories use fully qualified `funded_private.*`, receive factory-owned `assertIsolation(client)` (async actual catalog query on the accepted transaction client), and invoke it after BEGIN and before COMMIT. Existing owner/fingerprint/poison, durability, ACK/readback, stop/drain and captured late-archive rules remain mandatory.
- `createLedgerRepository` routes protected inserts to `sealed_entities` only for the actual primary writer. Existing private native producer predicates still validate exact row/state/store provenance before INSERT; sealed rows cannot UPDATE/DELETE. App updates touching a protected logical bucket refuse before SQL. Reads use role-appropriate fixed projections.
- Operator-only provisioning/admission uses a separate explicit provisioning entry point, never app/resident runtime initialization or a caller boolean. It creates and verifies roles/schema/empty namespace, then exact immutable markers/release. Runtime missing state always refuses.

## Referral directory/first-touch handoff to Root

Logical protected directory uses the existing `referralCodes[code]` and `referralWallets[wallet]` inverse records. First-touch is `referralAttributions[wallet]`, including explicit locked-none, with immutable generation binding and proof hash. They are one actual primary-writer transaction, INSERT-only; code generation is fixed server behavior, not caller SQL.

Root's fixed producer must verify the actual relation-bound wallet proof before allocating a code/sealing first-touch. The same initial wallet prompt binds version, stable generation digest, wallet, explicit inviter wallet+code (or locked-none), nonce, origin and expiry. Actual sealed code mapping must resolve that inviter; first-touch, nonce consumption and directory insertion commit atomically with a privately branded exact producer predicate. No old app challenge/session, HMAC claim, raw app JSON or caller verified flag can seed these records.

The original relation-binding gap is addressed by Root's versioned relation proof, private challenge/code/nonce redemption transaction, actual writer facade and separate identity service/client. Current positive source fixtures register the inviter and trader through actual signed SIWS proofs; no manual attribution JSON seeds a financial upline. Explicit valid locked-none first touch terminates the maintained readonly upline calculation. The index applies only the actual readonly app client composition; public preview POST remains503. Identity/service and production authenticated transport qualification remain separate owner checkpoints; this Core plan grants no SourcePermit.

## TDD tasks and ownership

- [x] Core: portable version3 policy/default/v2-readonly/role/credential pins and fake-owner denial RED tests; implement exact schema and keyless writer bootstrap contract.
- [x] Core: new explicit operator provisioning SQL/helper, actual catalog inspector, role-aware primary store and sealed-state routing. Never call legacy migration on v3 runtime.
- [x] Core: disposable network-none PostgreSQL fixture with actual owner/app/writer connections and separate private credential mount. Retain all previous positive case meanings under v3; no fake pool/role-label grants.
- [ ] Financial owner: actual app SQL DELETE/TRUNCATE/UPDATE/INSERT/SET ROLE/schema/temp/trigger/public-view/raw-wire attacks; writer least privilege, append guards, lost-ACK/late archive/restart regressions.
- [ ] Root: fixed native producer HTTP endpoints/client using real writer owner; relation-bound one-prompt proof helper/client/producer and sealed attribution. No SourcePermit activation merely because SQL isolation passes.
- [ ] Core/financial: validate app/writer server/DB/role/policy/current-release binding; real PostgreSQL restart; ACL/role/trigger drift during awaits and pre-COMMIT; readonly filesystem and credential access before/after checks.
- [ ] Freeze new exact source/test/native/inventory packet, preserve all prior archives; independent review before physical admission. No live DDL, deployments, keys or spending.

## Bootstrap-v1 partial checkpoint qualification

Implemented v3 strict role/credential pins, app pre-secret refusal, actual root readonly credential loading, separate primary-writer factory and opaque custody initializer, exact DB/server/role/owner/schema/ACL/function/trigger/view/column/constraint checks, sealed source routing, redacted history and private repository resolvers. All runtime v3 marker/release writes refuse; writer initialization preserves global API admission. Keyless credential parsing and connection construction redact private URL inputs. The app identity client is lifecycle-owned through one explicit optional shutdown controller; all old ten required roles remain required.

Own current checks:34focused portable and8actual SQL/PGFILE/native-bootstrap cases, with no skip/todo. The native fixture uses the existing network-none Unix TRUST harness, actual PG role/ownership and readonly mounts, captured public ProgramData with synthetic native RPC. It is not production HBA/password or chain/spending acceptance. Financial owner's separate SCRAM mechanism QA and actual private-ledger/restart tests are independently qualified, not added to this owner count. SourcePermits/signing/transport remain unavailable.

At this historical bootstrap-v1 checkpoint, strict legacy readonly clamping, shared fixture migration and the explicit operator CLI were pending. The current source implementation is qualified below. Actual production authenticated transport/credential mounts, physical source/setup permits and complete typed producer journeys remain unaccepted; neither checkpoint establishes operational readiness. No live state was changed.


## Isolation-v2 / operator source checkpoint

Current policy `version:3` uses strict `storage.isolation.version:2`: NOLOGIN owner, restricted app LOGIN, restricted custody-writer LOGIN, and separate privileged provisioner LOGIN. Actual catalog checks require the provisioner role to be LOGIN/SUPERUSER/CREATEDB/CREATEROLE with NOINHERIT/NOREPLICATION/NOBYPASSRLS; only its root-readonly credential is allowed to provision. The app/writer remain NOSUPERUSER/NOCREATEDB/NOCREATEROLE/NOINHERIT with no membership, ownership, schema CREATE, database CREATE/TEMP, raw custody read or history DELETE/TRUNCATE authority. Changing roles/storage/baseline/code/source quarantine changes the immutable generation, not a compatible release.

`FUNDED_DEVNET_GENERATION_OPERATOR_DATABASE_URL_FILE` and `_SHA256` are operator-only, root-owned mode0400 regular bytes on an actual readonly mount. They are refused by name before every app/resident loader branch. The distinct operator configuration digest pins literal Devnet selection, fixed public native RPC, private reference/hash and build; no caller pool, URL, store, constructor, native verifier or JSON policy creates operator authority. The native baseline/full approved ProgramData/router context is verified through the fixed SDK before the private operator reference opens. URLs/errors are sanitized. The independently reviewed actual production password/HBA/credential-mount packet is still required before activation; network-none Unix TRUST QA is not that evidence.

Fixed commands are `node server/devnet-generation-operator-cli.mjs provision` and `admit-release`. Initial provisioning accepts only schema0 and empty FILE (or exact same stable FILE marker after a failed SQL attempt), seeds the maintained approved public fee policy only when its immutable hash matches, and writes one immutable epoch plus release1. It never adopts old financial tables/FILE work, unknown markers, changed baseline, closed QA inventory or old source authority. Retry of an already acknowledged exact release is idempotent. Compatible release admission takes the same ledger advisory lock plus actual registry row lock/CAS, preserves the full stable identity and all existing originals, appends only the exact successor, and never mutates FILE. Real durability checks bracket COMMIT; acknowledgement and uncached same-connection readback precede any public success. A crash across the independent FILE/PG acknowledgements is handled by exact retained state, not a claim of atomic dual storage.

App/resident runtime initialization now validates only; legacy provision/admit exports always refuse. Configured legacy generation PostgreSQL readers use fixed readonly sessions, do not migrate, and refuse update callbacks before execution. Legacy context source producers cannot prepare/bind new launch/quote/receipt membership. Current producers require actual four-role primary writer context; no SourcePermit/setup/sign/send capability is issued. Readonly existing history is observational and does not become a new economic source. Legacy version3/isolation1 exposes only its marker and ordinary public rows; initialized admission/private sealed proof reads are unsupported.

Existing native registry/source/resident case names are retained. Shared current fixtures use actual four-role factory/PG/FILE/root mounts, real operator provision/release APIs, SDK loopback native reads and actual signed first-touch producer transactions. Native chain contents and QA keys remain synthetic engineering facts, not SBF execution or live financial acceptance. Exact server restart readbacks independently verify persisted history and original quote/receipt/source hashes and the actual database/server identity. SourcePermit activation, physical key loading/signing/send/recovery, production role/secret provisioning, price component/provider delivery and complete user journeys remain outside this checkpoint. No live CLI/DDL/deployment/spend was performed.
