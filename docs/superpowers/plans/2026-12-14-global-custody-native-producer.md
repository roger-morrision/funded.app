# Global custody reservations and native original producer implementation plan

> **For agentic workers:** REQUIRED SUB-SKILL: Use superpowers:executing-plans to implement this plan task-by-task. Root coordinates shared factory/schema/consumer changes; this implementer owns only the new custody modules and focused tests.

**Goal:** Provide one actual PostgreSQL authority budget ledger and a native, pre-sign original archive producer usable by all guarded Devnet financial flows.

**Architecture:** One private PG ledger reserves exact native costs across every participating family, generation and journal alias before any signer may run. The same authoritative PG transaction history retains the immutable unsigned message, prior wallet signatures, signing consumption, complete signed original, single transport reservation and native terminal evidence. Reward FILE state is a derived projection, never a second archive authority or a substitute commit receipt.

**Tech stack:** Existing Node, `pg`, Solana transaction/native proof helpers and actual store ownership registries. No new dependency or network operation is required to implement/test this foundation.

**Spec:** The root task, [generation plan](2026-12-14-devnet-generation-admission.md) Tasks 4–6 and [paired plan](2026-12-14-paired-claim-completion.md) shared original contract.

**Isolation supersession:** The [PostgreSQL isolation plan](2026-12-14-devnet-postgres-isolation.md) adds a required preactivation boundary. This plan's original same-role/app-side capability examples are historical engineering interfaces. Version3 uses an operator-owned `funded_private` schema and a separately authenticated, resident-only primary writer. The API has fixed redacted history access and cannot obtain raw contributions, full originals or an unsent custody signature. Its high-level resident requests are `/custody/prepare`, `/custody/submit-wallet`, `/custody/execute` and `/custody/recover`; custody signing, archive readback and the one-send attempt remain private to the resident. App credentials cannot resolve a writer, including through official aliases. Runtime never migrates protected SQL or provisions generation markers/releases. Native repository positives must be repeated through the actual initialized version3 writer before claiming this integration. Separate disposable SQL-role and SCRAM tests do not establish live credential, HBA or custody acceptance.

## Constraints and rulings

- Devnet library implementation only. No SSH, live signing/send, deploy, financial SourcePermit emission or Mainnet changes.
- Preserve the existing protected authority floor comparison: aggregate authority liabilities must leave **at least** 3,000,000,000 lamports. Existing flow checks that are stricter remain stricter. App-owner/wallet payer policies remain separate; an authority-zero wallet-paid fee is not charged to the authority.
- Preserve every existing fee, rent, priority, source-budget, receiving-wallet and per-flow cap. The developer 20,000,000-lamport rolling rule applies only to developer rows, including unresolved commitments without aging. No new common daily cap or invented worst-case allowance is introduced.
- Every physical writer must consume this ledger before global custody coverage can be claimed. Existing unintegrated writers remain unavailable in active generation mode. A new native trade fee event is not authority over a managed V3 vault.
- No caller-created pool, store facade, `archived:true`, callback, path/URL label or copied JSON can produce a private capability. Official `ownProcessStore` aliases retain the actual factory ownership; forwarding/copy wrappers do not.
- Ruling: one PG authority lock and actual balance observation replaces attempts to sum independent PG/FILE journals. File publication after PG is projection repair only. A crash cannot cause a second signer or sender.
- Ruling: message identity deduplicates identical native transactions across journal aliases. A changed generation/source/economic/cost/wallet contribution cannot adopt an old original. A compatible release preserves identity and only recovers its exact bytes.
- Ruling: missing native policy/cost/proof adapters deny before signing. The first implemented fixed adapters are paired phases and developer release; the reward owner extracts its existing pure payout canonicalizer for the fixed reward adapter. Further families use the same ledger after their own fixed native adapters are integrated, without callback registration.

## Ownership and exact storage contract

This implementer creates:

- `server/postgres/custody-reservations.mjs`: private transaction implementation, no public SQL/pool API.
- `server/custody-reservation-journal.mjs`: immutable transitions and private reservation/archive/transport brands.
- `server/custody-native-costs.mjs`: fixed canonical/native quote adapters and contextual balance brand.
- `server/custody-native-proof.mjs`: fixed native terminal verifiers and private terminal proof brand.
- `server/custody-native-producer.mjs`: owner-checked producer orchestration and retained-original recovery, without a caller signer/archive grant constructor.
- Portable tests, native-PG tests and new test helpers under custody-specific names.

Core owner alone adds `createCustodyReservationRepository({pool,ensureReady,assertOwned,onPoison,assertArchiveOwned})` to the actual factory **after** its private owner exists, plus `requireOwnedCustodyReservationRepository(store)`. Factory shutdown stops/joins the custody repository before pool close. Fresh-generation empty checks include both new tables.

Two private tables, excluded from generic/public state reads:

```sql
CREATE TABLE custody_reservations (
 reservation_id TEXT PRIMARY KEY,
 genesis_hash TEXT NOT NULL,
 authority TEXT NOT NULL,
 generation_id TEXT NOT NULL,
 family TEXT NOT NULL,
 message_hash TEXT NOT NULL,
 maximum_authority_debit NUMERIC(20,0) NOT NULL,
 reserved_at_ms BIGINT NOT NULL,
 terminal_slot BIGINT,
 terminal_at_ms BIGINT,
 revision BIGINT NOT NULL,
 payload JSONB NOT NULL,
 UNIQUE(genesis_hash,authority,message_hash)
);
CREATE TABLE custody_reservation_aliases (
 genesis_hash TEXT NOT NULL,
 authority TEXT NOT NULL,
 alias_key TEXT NOT NULL,
 reservation_id TEXT NOT NULL REFERENCES custody_reservations(reservation_id),
 payload JSONB NOT NULL,
 PRIMARY KEY(genesis_hash,authority,alias_key)
);
```

The global advisory lock is keyed by genesis + actual authority, across all families and generation IDs. Reserved maxima and native terminal slots are queried as scalar budget metadata; full wire history is read only for the selected original. Database-owned time supplies rolling developer budget accounting. Rows/aliases and existing original fields cannot be deleted, retargeted or overwritten.

Repository transactions accept only a synchronous transition carrying a module-private journal brand. The mutation kind is validated privately; arbitrary callbacks cannot enter. Before COMMIT, verify actual `synchronous_commit`, `fsync` and `full_page_writes`; require acknowledged COMMIT and exact uncached readback before returning any usable capability. Unknown finalizers, native query failures, idle failure or mismatched readback seal normal admission. A captured **archive-only** writer may still attempt to append the reserved exact signed result using the original actual pool, identity and method fingerprints while that owner is poisoned, but cannot release a hold, reserve, sign, send or clear uncertainty. Unsafe storage cannot be represented as a successful archive.

## Frozen request and capability API

The canonical request is:

```js
{
 version:1, generationId, generationIdentityDigest, genesisHash, authority,
 family, intentId, intentHash, phase, resourceKey,
 sources:[{kind:'protected-v3-launch',mint,sourceHash}],
 receivingWallets:[canonicalAddress],
 adapter:{kind,input},
 transactionBase64 // canonical unsigned/partially signed wire <=1232 bytes
}
```

`family` is an exact enum (`community`, `developer`, `agency`, `paired`, `daily`, `reward`, `x-funding`); a fixed native adapter determines it, not a caller's choice. Trade-event sources retain their separate exact typed identity when a supported consumer needs them. Active generation uses the actual admission's private store/FILE/RPC/release/source context. Unmarked inactive engineering/library use cannot be adopted as an active generation producer or emit a financial SourcePermit.

- `verifyCustodyNativeQuote({store,generation,request}) -> NativeCustodyQuote|null`: fixed adapter reconstructs the exact message/all signer mapping, validates retained wallet contributions, reads actual fee/rent/dependency/context data, and retains existing caps. No supplied verifier/cost callback is accepted.
- `createCustodyReservationJournal({store,generation})`: resolves the actual factory repository, no repository/pool injection.
- `reserve({request,quote}) -> {row,reservation,archiveWriter}`: one durable economic/signing reservation; source/message/wallet/cost/native balance pins are immutable. Identical replay returns its saved row without a new signer ticket. The same message with conflicting monetary facts refuses rather than taking a second hold.
- `consumeCustodySigningReservation(reservation,pins)`: one process use, after owner/current SourcePermit validation by the physical producer. Persistent signing consumption is never reopened after restart, expiry, failed native status or unknown ACK.
- `archiveWriter.archive({transactionBase64}) -> {row,original}`: verifies complete cryptographic signatures, exact saved message and every prior wallet signature, appends full bytes through captured actual ownership, COMMIT/readbacks, then mints `ArchivedCustodyOriginal`. This call does **not** require current source/session/release eligibility and cannot select another store/path.
- `requireCustodyReservation(value,pins)` / `requireArchivedCustodyOriginal(value,pins)`: readonly private-brand validators for core/consumers; copied descriptors refuse. No public register/setter/grant function exists.
- `verifyCustodyNativeTransport({store,generation,connection?,original}) -> NativeTransport|null`: static current native cost/message/lifetime/code/dependency checks, null transaction and historical status at a covering native context, finalized balances for every custody payer, exact retained original/quote. Known originals go to reconciliation. This is read-only evidence.
- `reserveTransport({original,preflight}) -> {row,permit?}` / `consumeCustodyTransportReservation(permit,pins)`: durable one-application-send reservation before physical raw send, `maxRetries:0`; lost reservation ACK permits no send, and timeout/restart permits no second send. These capabilities still carry `financialAdmission:false`; a separately reviewed actual physical `custody-send` permission remains mandatory. `recordTransportOutcome({permit,outcome:'submitted'|'uncertain',signature?})` retains the one-send outcome without certifying native payment or releasing liabilities.
- `verifyCustodyNativeTerminal({journalOriginal,...nativeInput}) -> NativeCustodyTerminal|null` and `publishTerminal({proof})`: fixed exact native success/failure verifier, immutable original/message/signature/all source-cost pins. A label, absent status or expiry is not terminal monetary evidence. Hold release additionally requires a true finalized authority balance covering the terminal slot and every relevant concurrently published terminal slot.
- `readOriginal({reservationId|alias})`, `stop()` and `drain()`: private retained record/recovery and complete operation ownership, including finalizers/readback and late archive writers.

The exact row payload contains the request, message bytes/hash, required signer inventory, wallet contributions, native quote and maxima, authority balance slot, permanent signing record, aliases, full original, transport reservation and native terminal evidence. Stable identity excludes changing observation slots; native observation freshness remains mandatory independently. No hold ages out.

Fixed quotes also carry `payerLiabilities` and `payerBalances`. The primary protected authority is always observed against its existing three SOL floor, even for zero authority debit. A community approval's separate native app owner is charged its own actual fee/rent, existing two-million-lamport maximum and half-SOL `gte` floor; user-paid wallet fees do not become authority liabilities. All participating actual custody payers acquire deterministic sorted PG advisory locks, across authority/generation aliases. Every related unresolved hold is charged to the same actual payer, and every payer requires finalized native balance evidence covering all applicable terminal slots before release. Only a fixed native adapter can add a custody payer; caller labels and public descriptors cannot do so.

## Signer residency and acknowledgement loss

The existing signer service flushes a decision/digest but computes/returns the signature afterward without retaining the message/signature. Its existing `/sign` ACK-loss contract is insufficient. A generic `remoteSign` callback cannot become the new producer.

The resident producer must look up/consume the same actual PG reservation, sign only its fixed message, archive/readback full original **before** returning usable bytes, and expose exact retained-record recovery by reservation identity. Lost HTTP/signer ACK then reads that durable original; it never recomputes a deterministic signature. A crash between local computation and durable archive remains a permanently consumed, held, unknown original; no replacement is inferred. A key-bearing process must have exclusive custody for the participating Devnet authority and every physical writer must use this producer before activation. Shared legacy signer integration is a separate root-owned hook; this foundation does not silently bless the old client.

The additive resident API is fixed as follows. `scope` is exactly `{genesisHash,authority,reservationId}`; it selects the actual saved row rather than an HTTP-supplied message or monetary policy.

```js
journal.beginSignerInvocation({...scope,publicKey})
 // -> {row,invocation?,archiveWriter}; only the first acknowledged/read-back CAS
 // returns invocation. Any prior start, including after restart, is recovery-only.
consumeCustodySignerInvocation(invocation,{store,publicKey,messageHash,reservationId})
 // -> immutable facts with financialAdmission:false; one local use.
archiveWriter.archiveContribution({publicKey,transactionBase64})
 // -> {row,contribution}; exact signature/message/wallet contributions committed
 // and read back through the previously captured actual owner before signer ACK.
journal.recoverContribution({...scope,publicKey}) // -> {row,contribution}
requireArchivedCustodyContribution(contribution,{store,publicKey,reservationId})
 // -> readonly retained facts; cannot satisfy requireArchivedCustodyOriginal.
```

Capture the archive writer before any physical key invocation. Partial contributions and their invocation markers are append-only. Full bytes still require `archiveWriter.archive` and its separate full-original brand before send. A crashed invocation with no retained contribution is permanently unknown; it cannot acquire another ticket. None of these facts is a financial permission.

The root-owned resident service must independently validate the actual generation's new fixed `custody-sign` permission **before** invocation/key access. Its scope binds the statically verified economic phase/family, reservation ID, quote hash, role/public key, exact intent/message and all managed sources. This permission cannot satisfy legacy operation scopes. A role is derived from fixed signer policy; no HTTP callback, supplied verifier, generic phase label or copied descriptor can select a key. SourcePermit issuance remains closed until that integration is independently reviewed. Root owns `signer-service.mjs` and `remote-signer.mjs`; this journal does not modify their existing endpoints.

## Tasks and tests

- [ ] RED ownership tests: JSON/fake pool/forwarding/copied store reject; official actual factory alias succeeds. Native PG/schema hooks are applied only by core owner.
- [ ] Implement private ledger/alias transactions and immutable preservation. RED/GREEN actual two-connection admission across families, same-wire alias dedupe, exact floor boundary, wallet-fee separation, developer-only rolling cap, unknown hold persistence and no age-out.
- [ ] Implement fixed native cost adapters. RED/GREEN wrong fee/rent/payer/message/wallet signature/source/program/native context; missing adapter/cost refuses before signer.
- [ ] Implement pre-sign reservation, captured archive-only writer and exact-original brands. RED/GREEN real COMMIT ACK loss, poisoned-owner late archive, durable restart, unknown signer ACK, exact wallet signature preservation, no replacement and forwarding/copy attacks.
- [ ] Implement one-send permit and fixed terminal proof adapters. RED/GREEN invalid/copy proof, wrong original, stale balance, concurrent terminal proof slot advance, failed native fee attribution, send reservation ACK loss and lifecycle drain.
- [ ] Consumer owner integrates the frozen producer into Task5A; coordinator integrates community/developer/agency/paired/Daily. FILE consumers repair projections from the authoritative PG archive; no best-effort dual-write assumption.
- [ ] Freeze exact source/test hashes, portable/native evidence and explicit unsupported adapters/residency/integration limits for independent review. No claim of global physical coverage, SourcePermit emission or Devnet acceptance before all consumers and resident signer are integrated and reviewed.
