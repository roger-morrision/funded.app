# Independent Devnet price component

Status: Root locked the interfaces for implementation; Core owns the distinct price bootstrap. No SourcePermit, key load, signature, send, live credential or deployment is authorized by this document. Root coordinates Core and runtime ownership; existing agency version2/global integration freezes remain unchanged.

## Approach and trust boundary

Use a distinct key-bearing price process with its own component configuration pin, peer token and actual opaque Core owner. It shares the existing authoritative isolated PG ledger with the primary resident. It independently rereads the saved reservation/native source and maintained public allowlist/market policy. It signs the unchanged Solana message as the second required signer, archives its exact partial contribution in PG before acknowledgement, and never sends. The primary authority signs last and privately sends once under its separate custody-send admission.

The legacy injectable `createPriceSignerServer`, its `/sign` endpoint and FILE journal cannot supply this ownership, global reservation or retained-original capability. Both its constructor and `loadPriceSignerRuntime` currently lack selected-generation refusal and need descriptor-first refusal before dependency or key reads. Generic legacy signer refusal must also recognize the new price selector. Inactive legacy behavior stays unchanged. Extending ordinary resident key roles would let one process load both keys. Neither approach meets the requested independent process boundary. Shared PG removes any need for the API to relay a price signature or partial wire.

## Core interface requested before code

- Add optional `runtimeRelease.priceConfigurationSha256` to the strict compatible-release schema. Its presence changes only the runtime release digest, never stable generation identity. Existing release history remains parseable without it. A price component requires it; ordinary app/resident/operator cannot substitute their pins.
- Add fixed `initializeDevnetGenerationPriceResident({env})` and private `requireDevnetGenerationPriceResident(owner)` returning frozen `{store,generation,policy,rewardStore,appStore}` from `server/devnet-generation-price.mjs`. No store, pool, connection, key loader or verifier arguments. Core composes actual app reader, same isolated writer, FILE and fixed SDK/native readers. Its owner is distinct from ordinary `requireDevnetGenerationCustodyResident`; no role fallback or global API-admission replacement. Private `requireDevnetGenerationPriceBootstrap(cap)` returns frozen `{policy,env,appStore,rewardStore,connection,databaseUrl}`; `assertDevnetGenerationPriceBootstrapCurrent(cap,{policy,env})` rechecks it. The context contains only its genuine `priceBootstrap`, never a custody-bootstrap label.
- Selection is literal `FUNDED_DEVNET_GENERATION_PRICE_RESIDENT=true`, both clusters Devnet, `FUNDED_SKIP_LOCAL_ENV=true`, exact root policy and price component digest. Ordinary resident/reset-preview/operator selectors must be absent. Core accepts only `PRICE_SIGNER_KEY_FILE`, `PRICE_SIGNER_CONFIG_FILE`, `PRICE_SIGNER_CONFIG_SHA256`, `FUNDED_DEVNET_BUYBACK_PRICE_SIGNER`, `FUNDED_PRICE_PEER_TOKEN_FILE` and existing exact private writer/reader/native/FILE references needed for this component. It refuses ordinary authority/keeper/referral/app-owner key references, generic signer handles, inline keys, operator credentials and API identity/execution tokens before file loading. Core never opens the price key or peer token.
- Core grants an actual private price bootstrap and current-release/store binding, recognized by fixed native context/public-price readers through its static validator. Caller booleans, labels, copied contexts and proxies cannot substitute. Mutable launch/source/quote/identity producers remain unavailable to this component; readonly native source inspection remains available.
- Existing `funded_private.custody_reservations` invocation/contribution arrays, immutable aliases and principal-budget metadata suffice. No new table, app raw-read grant, SQL role or price-specific shadow ledger is proposed.

Exact source filenames/exports are to be confirmed with Core. Core owns policy/registry/admission/factory/bootstrap; this lane does not edit those shared files concurrently.

## New private price modules owned by this lane

`server/custody-price-policy.mjs` exports:

```js
await verifyCustodyPricePolicy({resident,genesisHash,authority,reservationId})
// -> opaque private evidence or null; no key/source/signing grant
requireCustodyPricePolicy(evidence,{store,publicKey,reservationId,messageHash,quoteHash})
// -> immutable factual descriptor; copies/JSON refuse
evaluateCustodyPricePolicy(evidence,{store,publicKey,reservationId,messageHash,
  quoteHash,metadata,databaseNow})
// -> fixed durable invocation decision, only inside actual journal CAS
```

Evidence requires the actual price owner and actual private reservation, family agency, phase buyback, kind `agency-buyback-v1`, wholly unsigned retained request with required signers exactly authority then native activated price signer. No wallet contribution, prior full original, terminal or invocation may acquire a fresh price signature. Reload fixed `verifyCustodyNativeQuote`, exact request/message/cost/source pins and actual root-mounted public allowlist; use its maintained independent Kraken/app-market review/simulation and immutable economic aliases. Preserve actual stricter allowlist caps, hard order<=1SOL/daily<=5SOL, own-coin activation, liquidity clip, observation timing, total priority<=10,000 lamports, native role/code and exact authority floor. No guessed limits or caller config/fetch/review/clock injection.

The price public key must differ from all ordinary resident public roles, including keeper, referral and configured app-owner upgrade authority. The maintained public config already separates authority and upgrade authority; explicit new component admission additionally excludes keeper/referral reuse. No old signer behavior or live public allowlist is changed by this component check.

The journal adds one static fixed policy dispatch for the actual opaque price evidence and native price signer. It rechecks `requireCustodyAgencyPriceBudget` under existing deterministic authority/price locks using actual DB time and all existing holds; `includeNew:false` avoids charging the same reserved principal twice. `beginSignerInvocation` still durably consumes this signer once before key access. A missing/unknown ACK remains recovery-only permanently; no expiry/review failure/release can rearm it. Existing ordinary resident policies remain unchanged.

`server/custody-price-service.mjs` exports:

```js
await createCustodyPriceService({resident})
// -> {signContribution(input),recoverContribution(input),handle,stop,drain}
// input exactly {schemaVersion:1,reservationId,signerPublicKey}
```

Fresh path: own full lifecycle operation, reread exact actual row, require typed custody-sign SourcePermit for every saved source/phase/intent/message/quote/price public key, fixed price evidence, actual per-required-signer PG CAS+readback, recheck current admission, then lazy Linux nofollow private price key load matching native public role. No async freshness step occurs between detached signature creation and unconditional append/readback through the captured original writer. No changed blockhash, new request, deterministic re-sign, callback `archived:true` or alternate journal can recover an unknown invocation. Recovery reads only the exact retained contribution through actual PG ownership, even with SourcePermits closed; it never loads a key, calls prices or sends.

## Peer-only protocol and Root integration

Peer endpoints are POST `/price/contributions/sign` and `/price/contributions/recover`, exact input above, authenticated by distinct `FUNDED_PRICE_PEER_TOKEN_FILE` in only the price and primary resident processes. The primary also pins `FUNDED_PRICE_PEER_URL`; the price server needs no upstream URL. The API token never authenticates here. The locked status-only response is `{schemaVersion:1,reservationId,signerPublicKey,retained:true,originalOnly:true,financialAdmission:false}`: the primary resident rereads its same actual private PG instead of relaying raw bytes. GET `/health` returns `{ok,financialAdmission:false,signingAllowed:false}`; no legacy `/sign` route.

Root owns the primary peer client and execution integration. It can request the price contribution only for the actual saved fixed agency reservation, then reloads PG and signs authority last. The API receives only its existing redacted high-level status. No full/partial price wire or unsent first signature is exposed to API credentials. If a future peer operation needs raw data, it requires a separate reviewed peer-only contract; this plan does not add one.

## TDD and completion evidence

1. Portable RED: absent/copied owner and evidence, descriptor/accessor/callback input, ordinary role fallback and API/legacy endpoint denial; no key/token getter evaluated. GREEN with narrow modules only after interface lock.
2. Actual current four-role owner RED/GREEN: distinct price pin/component, actual native activated public role and readonly public policy, API/primary owner refusal, same authoritative reservation/history/price principal accounting. Core's actual private fixture produces owners; no fake pool/label/register grant.
3. Source-closed actual service refuses before key/token/network. A synthetic QA key is used only in an explicitly engineering-only fixed native case when actual reviewed admission capability permits it; no test/env permit constructor is introduced. If SourcePermits remain closed, positive physical signing stays untested/unavailable and is reported as such.
4. Actual PG per-signer race, unknown signer ACK, archived contribution readback/reopen/compatible release, immutable same message, late exact archive after refusal, lifecycle drain/stop and missing retained contribution recovery-only. Preserve all prior original bytes and permanent principal holds.
5. Fixed peer HTTP authentication/body bounds, token separation, no raw API response and no sends. Freeze exact owned source/tests, required portable names and scoped native logs for independent review. No deployment or live financial acceptance follows from synthetic QA.

## Implemented engineering checkpoint

The fixed policy, service, static per-required-signer journal dispatch, legacy selected-mode refusals and `initializeCustodyPriceRuntime({env})` / `scripts/run-custody-price.mjs` entry now exist. The price service and peer protocol return only the locked retained-status shape. Root's separate peer client rereads actual private PG; an acknowledgement cannot stand in for retained bytes.

Four current-isolation native cases pass with actual Core price owners and real disposable PG: API/primary owner impersonation refusal; separate Node CLI startup, health, raw-route404, source-closed signing and post-listen SIGTERM drained exit0; private native price evidence, concurrent signer CAS, unknown-invocation recovery-only, exact offline QA partial archive/status-only HTTP and new-owner reopen; and whole-operation ownership through a genuine PG table lock/global drain plus sealed-root input denial. The fixture uses a nonexistent price key reference, so these cases do not exercise the physical service key loader or produce a service signature. Only deterministic QA signing outside the service supplies the archival regression's partial bytes. SourcePermits remain closed.

The SDK fixture models native accounts/transactions and external price feeds, not SBF execution or a live provider. It supplies required SDK envelope fields for older synthetic birth/log events without claiming their economic cost proof; economic transaction metadata stays unchanged. The fresh native check includes actual-owner/pool reopen, not PostgreSQL server restart, process crash during signing, a real price signer acknowledgement loss, compatible-release reproof or mid-bootstrap signals. Production image/secret mounts/authentication, distinct peer-token provisioning and all positive physical source/sign/send acceptance remain outstanding. The code and bounded evidence require independent review before integration or activation.
