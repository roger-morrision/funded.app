# Fixed Reward-vault SourcePermit Contract

> **Status: Root locked; bounded source implemented and reviewed; genuine acceptance pending.** Scope is only protected-v3-launch-setup / reward-vault-v1 / vault / actual primary authority / custody-sign and custody-send. Reconstructed maintained prerequisites and the fixed private issuer now have actual isolated-owner QA evidence, including a deterministic key, immediate archive, single synthetic send and terminal recovery. The original unfinished prototype and its RED diagnostic remain preserved in ignored `tmp/` storage. The [source verification record](../../evidence/devnet-activation-source-verification-2026-12-14.json) defines the exact engineering scope; no operational activation or live financial acceptance is established.

**Goal:** Make one genuinely eligible, newly created Devnet reward-vault setup executable through the existing private custody journal, while every other source/operation remains closed.

**Architecture:** A custody-only fixed issuer verifies the actual immutable reservation, fresh native quote, current setup identity and setup-specific eligibility. It returns an ephemeral module-private source eligibility brand. Existing role-policy, signer invocation, archive and transport brands remain independently mandatory; a SourcePermit cannot replace any of them.

**Spec:** [remaining activation plan](2026-12-14-remaining-activation-tasks.md) Task 1; [setup v1](../../../tmp/devnet-launch-setup-freeze-20261214-v1.json) and [independent closure](../../../tmp/devnet-launch-setup-v1-independent-closure-20261214.json); [global custody contract](2026-12-14-global-custody-native-producer.md).

## Exact first scope

| Dimension | Accepted first contract | Refusal |
| --- | --- | --- |
| Owner | Actual primary `custodyResident`, its actual writer store/generation/rewardStore and current isolation2 policy | App reader, PRICE purpose, keyless resident, inactive owner, copied/forwarding owner or caller pool/callback |
| Fixed financial work | `family:'reward'`, adapter `reward-vault-v1`, `phase:'vault'`, canonical authority-only initialize-reward-vault message | Other reward phases, registration/router initialization, trade events, community, agency, developer, X, paired, residual, admin and arbitrary labels |
| First source kind | Fixed literal `protected-v3-launch-setup`; exact `{kind,mint}` selector resolves the saved reservation's `sourceHash` to a private setup record | Generic `protected-v3-launch`, plain pairs or a setup JSON object do not gain a new permission through this first dispatcher |
| Setup identity | Fresh `verifyRewardVaultSetupEligibility({context,mint,setupId})` and its opaque actual-context validator, replaying private setup, signed policy, approved fee receipt and native creation | Public launch row, native creation JSON, copied identity, missing/private-row mismatch or stale native/policy/code proof |
| Signer | Exactly the generation's protected authority, role `authority`, required signers `[authority]`, no wallet/independent contributions | Keeper, referral, community app-owner, PRICE, arbitrary signer or any wallet-required message |
| Operations | `custody-sign` for the exact authority contribution; `custody-send` for the same complete archived original | A generic `key-load`, setup enable switch, arbitrary phase/action or general source grant |

This source kind is a fixed native request variant; generic `generation.inspectSource` still does not accept it as registered membership. Existing registered-source and preparation-ID original recovery paths keep their behavior; neither is forced through a new setup lookup merely to recover old bytes.

## Issuer and request interface

**Implementation module:** `server/devnet-generation-custody-source.mjs`. Its internal `createGenerationCustodySourceAdmission({context})` is composed only by the actual custody branch of `server/devnet-generation-admission.mjs:createAdmission`. App/PRICE/other branches retain the current unsupported methods. No public constructor accepts an allowlist, verifier, row, quote, repository, policy callback or boolean grant.

Keep the existing physical caller shape. `generation.requireSource(request)` accepts exactly one of:

```js
// Authority-role signature eligibility; values must match the actual saved row.
{
 source:{kind:'protected-v3-launch-setup',mint}, operation:'custody-sign',
 family:'reward', intentId, intentHash, phase:'vault', messageHash,
 reservationId, quoteHash, signerPublicKey:authority
}
// Transport eligibility for the exact complete archived original.
{
 source:{kind:'protected-v3-launch-setup',mint}, operation:'custody-send',
 family:'reward', intentId, intentHash, phase:'vault', messageHash,
 reservationId, quoteHash, wireHash
}
```

`assertDevnetGenerationSourcePermit({generation,permit,...request,store,rewardStore})` continues to resolve the permit from the existing private `sourcePermits` WeakMap and call `generation.assertCurrent`. Both operations reject accessors/unknown keys before dependencies and snapshot primitive request fields before the first await. Neither HTTP nor caller JSON can construct or serialize a usable permit.

The permit's private record pins actual context/store/FILE identity, epoch/generation digest/genesis, current compatible release owner, program/ProgramData hash, authority/role/operation, setupId/sourceHash/native birth slot+block time, launch preparation and policy hashes, reservationId/requestHash/intentHash/phase/messageHash, saved quoteHash, required signer inventory and, for transport, exact archived wireHash/signature. Saved quoteHash is `custodyHash(row.quote)`; a new lower-cost quote does not replace that immutable original hash.

## Eligibility that setup-v1 facts do not supply

Setup v1 proves native-created + canonical creator-policy/current code provenance. It deliberately does not prove service-fee acceptance or complete registration. **A first positive permit must require a fixed private setup-eligibility verifier; merely obtaining the setup identity is insufficient.** This is an implementation prerequisite, not a permanent unsupported end state.

Proposed `server/custody-launch-setup-eligibility.mjs:verifyRewardVaultSetupEligibility({custodyResident,setupIdentity})` reconstructs the exact checks that precede `v3AuthorityKeypair()` in `routes/launch-registration.mjs`, using actual private state/native readers. It takes no caller quote/receipt/provider callback. Its result is an ephemeral private eligibility brand pinned to setupId, creator policy hash and native original, never a `paid:true` object.

- Verify saved launch-service quote identity, payer, canonical signed policy amount/recipient/policyHash and creation transaction/window; use `verifyLaunchServiceFee` for exact same-transaction transfer/memo/treasury delta and actual finalized signatures. `generation.assertQuoteBinding` alone only checks generation/release labels and is not private fee-quote provenance.
- Establish trusted private launch-service quote/policy capture before approval if the current app-writable quote cannot supply it. Proposed `custody-launch-service-quote.mjs` must derive the existing approved economics from the private effective policy and retain an immutable original; do not trust a lower amount copied into public SQL or invent a new fee.
- Preserve signed metadata, current V3 program/protected router readiness, split/beneficiary identity and enabled agency/X/package prerequisites already required before setup. Unsupported optional prerequisites must have an explicit narrow refusal, not an ignored check.
- Do not claim later developer-lock/community-reserve/final registration conditions are already complete. Those remain subsequent gates. No public launch or full managed membership is published until its actual native setup proof and full registration checks succeed.

## Actual journal and native checks

1. Validate the actual custody context and current component/environment/mount/DB role bindings. Read the reservation through the factory-owned private journal; validate every request field against its immutable original. Reject missing, foreign epoch, changed economic identity, unsupported adapter and ordinary/public writer rows.
2. Resolve the reservation's setup sourceHash through the actual private setup repository, then re-inspect its native creation, canonical creator policy and current code. Require birth slot after the original absence/baseline, valid recorded birth time and the exact mint/preparation/source identity. Never synthesize registered membership.
3. Require the fixed eligibility brand above. Reconstruct a fresh actual `verifyCustodyNativeQuote({store,generation,request:row.request})`; validate its actual store brand, requestHash and messageHash, active generation, authority-only signer list, zero wallet debit/contributions, exact canonical vault target and absent target account.
4. Require fresh payer inventory/floors to match the saved policy and maximum debit not to exceed the retained reservation. Existing stricter limits and actual fee/rent/priority rules remain intact. Actual balances must include every relevant native terminal slot; unknown reservations do not age out.
5. Proposed fixed `journal.inspectSourceAdmission({scope,quote,operation,signerPublicKey?,wireHash?})` performs a no-mutation check under the existing payer locks using the actual private quote, DB clock and complete metadata. It reuses `requireCustodyPayerBudgets(...,includeNew:false)` for the already held reservation. It accepts no caller transition callback and cannot return a new signer/send ticket. Root owns the journal/repository implementation of this proposed method; exposing the pool or summing app/FILE projections is excluded.
6. Recheck actual owner/release/store/FILE and immutable request pins after each external/native/SQL await before returning the private permit. If a later terminal slot outpaces the observed balance, refresh the same facts or refuse; never rebuild a message or reserve another action to recover freshness.

## Expected journal transitions during revalidation

| Permit stage | Allowed state / mandatory separate capability | Must refuse or recover |
| --- | --- | --- |
| New sign permit | Reservation exists; exact canonical unsigned request; no authority invocation/contribution/original/transport/terminal yet | Any previously consumed signer invocation means recovery only, even if signature bytes are missing |
| Sign permit after own invocation CAS | Same immutable row plus exactly the expected authority/message invocation with actual private policy decision; physical signer must consume the separate opaque `CustodySignerInvocation` once | A source permit alone cannot authorize key opening or substitute for the invocation capability; foreign/duplicate/changed invocation refuses |
| Signature produced | Exact full/contribution bytes go immediately to the pre-captured archive writer, without a new freshness await first | Later source revocation never discards signed bytes or permits re-signing; unknown archive/ACK remains recovery only |
| New send permit | Same complete cryptographically verified archived original; no prior transport or terminal; actual native transaction/status both unknown under existing fixed preflight | Known/uncertain/finalized original reconciles; expired lifetime cannot create a replacement |
| Send permit after own transport CAS | Same exact message/wire and durable `reserved` send slot; physical sender must consume its separate opaque transport permit once | Existing transport before this request never grants a new attempt; changed wire/signature, terminal or conflicting slot refuses |

`assertCurrent` must allow these exact expected CAS transitions rather than invalidating its own legitimate invocation/transport step. It must not let a copied durable invocation row replace the opaque invocation ticket. Implementing this requires tests for two concurrent source permits around the same journal CAS: one actual key/sign/send opportunity, the other recovery only.

## Required physical ordering

**Authority signature:** validate source → bind actual authority role → fixed policy → current source/role → durable signer invocation CAS → revalidate current source/role and same budget → consume actual invocation → open the pinned authority key → revalidate before use → sign synchronously → immediately archive exact bytes. No global `key-load` permit or alternate signer endpoint exists.

Root must place the last source revalidation **after** awaited role checks and immediately before synchronous key opening, and again after any subsequent await before signing. A role-current await must not silently replace the source check. Keep existing key-file restrictions and key-byte wiping. If revocation occurs after key opening, refuse use and preserve any already produced bytes through the archive path.

**Transport:** recover the exact complete original → current source and actual native preflight → global transport CAS → post-await source/role/budget check → consume opaque transport ticket → invoke one send on the same bytes. Any acknowledgement loss retains uncertainty; native terminal reconciliation releases holds only through existing proof-bound journal publication. There is no new send during source-closed recovery.

The complete issuer/revalidator/physical request must enter `trackProcessOperation` before the first owner/native/SQL await. Stop denies new roots; accepted work and archive children stay joined. Unknown finalizers keep drain unconfirmed. The new code must not reset lifecycle failures to make a test pass.

## TDD slice after Root locks the contract

- [ ] Add fixed setup native-quote positives first (Root-owned modules), retaining generic inspector refusal and private setup identity pins. Test missing service-fee/eligibility provenance as a negative, not a positive fixture shortcut.
- [ ] Implement private eligibility and a genuine positive synthetic fixture with the actual approved fee quote/creator signature/native atomic transfer. Add altered fee/treasury/payer/creator/program/birth/epoch and app-written-label negatives. Retain the distinction between engineering evidence and genuine payment acceptance.
- [ ] Add `tests/native-linux/devnet-generation-custody-source.test.mjs`: actual primary owner + exact setup reservation positive; app/PRICE/copy/other family/role/source kind and missing/changed eligibility negatives; current-code/release/owner changes after awaits; budget/balance/terminal-slot races; concurrent signer/transport CAS and unknown ACK/restart original retention.
- [ ] Implement the issuer and proposed fixed journal admission check only for this contract. Keep `requireRouterInitialization`, `requireRegistrationSetup`, `requireTradeFeeSource`, other `requireSource` operations and unintegrated writers closed.
- [ ] Extend prepared HTTP/runtime tests to demonstrate one actual local authority-key/sign/archive/send pipeline with deterministic QA keys and a synthetic bank, plus no-wire API projection and global drain. Freeze and independently review before a separately authorized real Devnet canary; no live key or send follows from the local positive.

**Files requiring coordinated ownership after lock:** `devnet-generation-admission.mjs`, new `devnet-generation-custody-source.mjs`, proposed eligibility/quote modules, Root's preparation/native reward-cost modules, `custody-reservation-journal.mjs`/private repository, `custody-resident-signer.mjs` and `custody-resident-execution.mjs`. The independently reviewed four setup-v1 files remain unchanged unless a separate reviewed delta is necessary.

**Lock decisions requested of Root:** accept the single source/adapter/authority-operation scope; accept the explicit private fee-eligibility prerequisite and fixed no-mutation journal admission interface; lock the expected pre/post-CAS revalidation states and key/send ordering. The contract describes an achievable positive path and its missing source pieces; it does not label permanent refusal as completion.
