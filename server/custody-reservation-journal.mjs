import assert from 'node:assert/strict';
import {communityCustodyRole,requireCommunityInspection} from './custody-native-community-adapter.mjs';
import bs58 from 'bs58';
import * as factory from './postgres-store.mjs';
import {isDeepStrictEqual as same} from 'node:util';
import {processLifecycle} from './process-lifecycle.mjs';
import {custodyHash,decodeCustodyWire,requireCustodyNativeQuote,requireCustodyNativeBalance} from './custody-native-costs.mjs';
import {requireCustodyRepositoryCommit} from './postgres/custody-reservations.mjs';
import {requireCustodyNativeTerminal} from './custody-native-proof.mjs';
import {custodyAliasKey} from './custody-identities.mjs';
import {requireCustodyNativeTransport} from './custody-native-transport.mjs';
import {requireCustodyPayerBudgets,requireCustodyPayerCompatibility,requireCustodyCommunityMintBudget,requireCustodyAgencyPriceBudget} from './custody-budget-policy.mjs';
import {requireDevnetGenerationAdmission} from './devnet-generation-admission.mjs';
import {assertDevnetGenerationCustodyBootstrapCurrent} from './devnet-generation-custody.mjs';
import {requireDevnetGenerationCurrentPolicy,devnetGenerationDigests} from './devnet-generation-policy.mjs';
import {assertDevnetGenerationStateCurrent} from './devnet-generation-registry.mjs';
import {requirePairedFundingEnabled,requirePairedFundingQuote} from './custody-paired-source.mjs';
import {inspectAutomaticRewardGenerationSync} from './automatic-reward-file-repository.mjs';
import {evaluateCustodyResidentPolicy} from './custody-resident-policy.mjs';
import {evaluateCustodyPricePolicy} from './custody-price-policy.mjs';
import {custodyManagedFundingMutationKind} from './custody-managed-funding.mjs';

// signing.consumed seals the economic reservation, not a signer call. A new
// community row explicitly starts with an empty append-only invocation list.
// Older rows without that marker stay recovery-only even if no wire is visible.
export function communitySignerUninvoked(row){
 return row?.request?.family==='community'&&row.revision===1&&row.signing?.consumed===true
  &&row.signing.messageHash===row.messageHash&&Array.isArray(row.signerInvocations)&&row.signerInvocations.length===0
  &&Array.isArray(row.requiredSigners)&&row.requiredSigners.length===1
  &&Array.isArray(row.walletContributions)&&row.walletContributions.length===0
  &&!Object.hasOwn(row,'contributions')&&!Object.hasOwn(row,'original')
  &&!Object.hasOwn(row,'transport')&&!Object.hasOwn(row,'terminal');
}

const mutations=new WeakMap(),reservations=new WeakMap(),originals=new WeakMap(),invocations=new WeakMap(),contributions=new WeakMap(),transports=new WeakMap();
const inspections=new WeakMap(),inspectionWork=new WeakSet(),launchBudgetWork=new WeakSet(),launchBudgets=new WeakMap();
const transition=(kind,work)=>{mutations.set(work,kind);return work;};
const payerLocks=(quote,authority)=>[...new Set([authority,...(quote?.payerLiabilities||[]).map(p=>p.payer),...(quote?.policy.agencyPriceBudget?[quote.policy.agencyPriceBudget.priceSigner]:[])])];
const scope=(request,quote)=>{const aliasKey=custodyAliasKey(request);return{genesisHash:request.genesisHash,authority:request.authority,payerKeys:payerLocks(quote,request.authority),reservationId:custodyHash({domain:'custody-original-v1',genesisHash:request.genesisHash,authority:request.authority,messageHash:decodeCustodyWire(request.transactionBase64).messageHash}),aliasKey,aliasKeys:[aliasKey,...(quote?.economicAliases||[]).map(a=>custodyAliasKey(request,a))]};};
const view=row=>({reservationId:row.reservationId,generationId:row.request.generationId,generationIdentityDigest:row.request.generationIdentityDigest,genesisHash:row.request.genesisHash,authority:row.request.authority,family:row.request.family,intentId:row.request.intentId,intentHash:row.request.intentHash,phase:row.request.phase,messageHash:row.messageHash,request:row.request,quote:row.quote,financialAdmission:false});
export function requireCustodyJournalMutation(work){const kind=mutations.get(work)||custodyManagedFundingMutationKind(work);assert(kind,'Actual private custody journal transition required.');return kind;}
// A pre-creation readiness check under the same operator + payer locks as
// reservation. This read-only observation cannot reserve or sign anything.
export async function inspectStandardVaultBudget({store,generation,balance,maximumDebitLamports,heldId=null}){
 const {context,policy}=requireDevnetGenerationAdmission(generation),{authority}=policy.generation.deployment;
 assert(context.custodyBootstrap&&context.store===store&&Number.isSafeInteger(maximumDebitLamports)&&maximumDebitLamports>0);
 const bank=requireCustodyNativeBalance(balance,{store,authority}),repo=factory.requireOwnedCustodyReservationRepository(store);
 const inspect=({row,metadata,generationState})=>{
  assertDevnetGenerationStateCurrent(context,{devnetGenerations:{active:generationState}});
  if(heldId){
   const own=metadata.find(r=>r.launchHold?.preparationId===heldId);
   assert(own?.authority===authority&&BigInt(own.maximumAuthorityDebitLamports)>=BigInt(maximumDebitLamports),'Retained Standard vault capacity unavailable.');
  }
  requireCustodyPayerBudgets({liabilities:[{payer:authority,maximumDebitLamports:String(maximumDebitLamports),floorLamports:'3000000000',floorComparison:'gte'}],
   balances:[bank],metadata,includeNew:!heldId});
  return {row,facts:true};
 };
 launchBudgetWork.add(inspect);
 const scope={authority,genesisHash:policy.generation.genesisHash,reservationId:custodyHash({domain:'standard-vault-budget',authority})};
 assert(await repo.inspectSourceAdmission(scope,inspect));assert.equal(factory.requireOwnedCustodyReservationRepository(store),repo);
 const capacity=Object.freeze({maximumAuthorityDebitLamports:String(maximumDebitLamports)});
 if(!heldId)launchBudgets.set(capacity,({row,metadata,generationState})=>{
  assert.equal(factory.requireOwnedCustodyReservationRepository(store),repo);
  const g=policy.generation;
  assert(row.kind==='standard-v3-launch-send'&&row.maximumAuthorityDebitLamports===capacity.maximumAuthorityDebitLamports
   &&row.binding.authority===authority&&row.binding.genesisHash===g.genesisHash&&row.binding.generationId===g.generationId
   &&row.binding.generationIdentityDigest===generation.publicDescriptor().generationIdentityDigest,'Standard launch hold binding differs.');
  inspect({row,metadata,generationState});
 });
 return capacity;
}
export function requireStandardVaultCapacity(capacity,locked){
 const validate=launchBudgets.get(capacity);assert(validate,'Actual Standard vault balance required.');
 launchBudgets.delete(capacity);validate(locked);
}
function replaceStandardLaunchHold(metadata,request,quote){
 const setup=quote.nativeSource?.setup;
 if(!setup?.standardAgency)return metadata;
 assert(request.adapter.kind==='reward-vault-v1'&&same(request.sources,[{kind:'protected-v3-launch-setup',mint:setup.mint,sourceHash:setup.setupId}]));
 const own=metadata.filter(r=>r.launchHold&&same(r.launchHold.binding,setup.binding)&&r.authority===request.authority
  &&r.launchHold.mint===setup.mint&&r.launchHold.signature===setup.native.signature);
 assert(own.length===1,'Exact retained Standard vault capacity required.');
 return metadata.filter(r=>r!==own[0]);
}
export function requireCustodyJournalInspection(work){if(launchBudgetWork.has(work))return 'launch-budget';assert(inspectionWork.has(work),'Actual private custody source inspection required.');return 'source-inspection';}
export function requireCustodySourceAdmissionInspection(value,pins={}){const saved=requireScoped(inspections,value,pins,'source admission inspection');saved.check();return structuredClone(saved.descriptor);}
function exactData(value,required,optional=[]){
 assert(value&&[Object.prototype,null].includes(Object.getPrototypeOf(value)),'Exact custody inspection data required.');const descriptors=Object.getOwnPropertyDescriptors(value),keys=Reflect.ownKeys(descriptors);
 assert(required.every(k=>Object.hasOwn(descriptors,k))&&keys.every(k=>typeof k==='string'&&[...required,...optional].includes(k)),'Unknown or missing custody inspection field.');
 const copy={};for(const k of keys){const d=descriptors[k];assert(d.enumerable&&Object.hasOwn(d,'value'),'Custody inspection accessors refused.');copy[k]=d.value;}return copy;
}
function sourceInspectionInput(value){
 const p=exactData(value,['scope','quote','operation'],['signerPublicKey','wireHash']),pins=exactData(p.scope,['genesisHash','authority','reservationId','requestHash','messageHash','quoteHash']);
 for(const v of Object.values(pins))assert(typeof v==='string'&&v.length>0,'Exact immutable custody inspection pins required.');
 assert(['custody-sign','custody-send'].includes(p.operation),'Unsupported custody source inspection operation.');
 if(p.operation==='custody-sign')assert(typeof p.signerPublicKey==='string'&&!Object.hasOwn(p,'wireHash'),'Exact custody authority signer required.');
 else assert(typeof p.wireHash==='string'&&!Object.hasOwn(p,'signerPublicKey'),'Exact custody original wire hash required.');return{...p,scope:pins};
}
export function requireCustodyReservation(value,pins){const saved=reservations.get(value);assert(saved,'Actual owned custody reservation capability required.');for(const[k,v]of Object.entries(pins||{}))if(k==='store')assert.equal(factory.requirePostgresStoreIdentity(v),saved.identity,'Custody actual store owner differs.');else assert.equal(saved.descriptor[k],v,'Custody reservation pins differ.');return structuredClone(saved.descriptor);}
export function consumeCustodySigningReservation(value,pins){const saved=reservations.get(value),descriptor=requireCustodyReservation(value,pins);saved.check();assert(!saved.used,'Custody signing reservation already consumed.');saved.used=true;return descriptor;}
export function requireArchivedCustodyOriginal(value,pins){const saved=originals.get(value);assert(saved,'Actual acknowledged custody original archive required.');for(const[k,v]of Object.entries(pins||{}))if(k==='store')assert.equal(factory.requirePostgresStoreIdentity(v),saved.identity,'Custody actual archive owner differs.');else assert.equal(saved.descriptor[k],v,'Custody original pins differ.');return structuredClone(saved.descriptor);}
function requireScoped(map,value,pins,label){const saved=map.get(value);assert(saved,'Actual owned custody '+label+' required.');for(const[k,v]of Object.entries(pins||{}))if(k==='store')assert.equal(factory.requirePostgresStoreIdentity(v),saved.identity,'Custody actual owner differs.');else assert.equal(saved.descriptor[k],v,'Custody '+label+' pins differ.');return saved;}
export function requireCustodySignerInvocation(value,pins){return structuredClone(requireScoped(invocations,value,pins,'signer invocation').descriptor);}
// A committed invocation proves one-shot retention only. Physical key use still
// requires the fixed resident producer and actual generation signing permission.
export function consumeCustodySignerInvocation(value,pins){const saved=requireScoped(invocations,value,pins,'signer invocation');saved.check();assert(!saved.used,'Custody signer invocation already consumed.');saved.used=true;return structuredClone(saved.descriptor);}
export function requireArchivedCustodyContribution(value,pins){return structuredClone(requireScoped(contributions,value,pins,'signature contribution').descriptor);}
export function requireCustodyTransportReservation(value,pins){return structuredClone(requireScoped(transports,value,pins,'transport reservation').descriptor);}
export function consumeCustodyTransportReservation(value,pins){const saved=requireScoped(transports,value,pins,'transport reservation');saved.check();assert(!saved.used,'Custody transport reservation already consumed.');saved.used=true;return structuredClone(saved.descriptor);}
// Only new wallet-first reservations carry this affirmative, append-only
// empty inventory. Revision one and the immutable message guard are required
// again under the payer lock before any physical signer invocation.
export function pairedSignerUninvoked(row){
 const r=row?.request,i=r?.adapter?.input?.intent;
 return r?.family==='paired'&&r.phase==='funding'&&r.adapter?.kind==='paired-phase-v1'&&Boolean(i)
  &&['creator','referral'].includes(i.kind)&&r.authority===i.authority&&row.revision===1&&row.signing?.consumed===true
  &&row.signing.messageHash===row.messageHash&&Array.isArray(row.signerInvocations)&&row.signerInvocations.length===0
  &&same(row.requiredSigners,[i.wallet,i.authority])&&Array.isArray(row.walletContributions)&&row.walletContributions.length===1
  &&row.walletContributions[0]?.publicKey===i.wallet
  &&!['contributions','original','transport','terminal'].some(k=>Object.hasOwn(row,k));
}
export function createCustodyReservationJournal({store,generation}){
 assert(typeof factory.requireOwnedCustodyReservationRepository==='function','Actual owned custody factory repository required.');
 const repo=factory.requireOwnedCustodyReservationRepository(store),identity=factory.requirePostgresStoreIdentity(store);repo.check();let stopped=false;const active=new Set();
 const accepting=()=>{assert(!stopped,'Custody journal admission stopped.');repo.check();};
 const run=(name,work)=>{const p=processLifecycle.runOperation('custody-'+name,work);active.add(p);void p.then(()=>active.delete(p),()=>active.delete(p));return p;};
 const primary=()=>{
  accepting();const owned=requireDevnetGenerationAdmission(generation);assert(owned.context.custodyBootstrap&&!owned.context.priceBootstrap,'Actual primary custody generation required for source inspection.');
  requireDevnetGenerationCurrentPolicy(owned.policy);assertDevnetGenerationCustodyBootstrapCurrent(owned.context.custodyBootstrap,{policy:owned.policy,env:owned.context.env});
  assert.equal(factory.requirePostgresStoreIdentity(owned.store),identity,'Custody inspection generation owner differs.');factory.requireOwnedCustodyPreparationRepository(store);generation.assertStoreBindings({store});return owned;
 };
 const currentFile=()=>{
  const owned=primary(),file=inspectAutomaticRewardGenerationSync(owned.rewardStore),{runtimeReleaseDigest,...marker}={version:1,generation:owned.policy.generation,...devnetGenerationDigests(owned.policy)};
  assert(file.namespace===owned.context.fileNamespace&&same(file.devnetGeneration,marker),'Generation FILE namespace/marker changed after locked custody inspection.');
 };
 function inspectHeld(p,fresh,expected,ticket){
  const inspect=({row,metadata,databaseNow,generationState})=>{
   const owned=primary();assertDevnetGenerationStateCurrent(owned.context,{devnetGenerations:{active:generationState}});assert(row?.signing&&row.signing.consumed&&!row.terminal,'Actual unresolved held custody reservation required.');
   const request=row.request,wire=decodeCustodyWire(request.transactionBase64),descriptor=generation.publicDescriptor();
   for(const[k,v]of Object.entries(p.scope))assert.equal(k==='genesisHash'||k==='authority'?request[k]:k==='quoteHash'?custodyHash(row.quote):row[k],v,'Immutable custody source inspection pins differ.');
   assert(row.requestHash===custodyHash(request)&&row.quote.requestHash===row.requestHash&&row.quote.messageHash===row.messageHash&&row.quote.economicHash===row.economicHash&&row.maximumAuthorityDebitLamports===row.quote.maximumAuthorityDebitLamports,'Saved custody request/quote identity differs.');
   assert(row.messageHash===wire.messageHash&&row.messageBase64===wire.message.toString('base64')&&same(row.requiredSigners,wire.requiredSigners)&&same(row.walletContributions,wire.signatures)&&row.signing.messageHash===row.messageHash,'Saved custody message or signer inventory differs.');
   assert(request.generationId===descriptor.generationId&&request.generationIdentityDigest===descriptor.generationIdentityDigest&&request.genesisHash===primary().policy.generation.genesisHash&&request.authority===primary().policy.generation.deployment.authority,'Current custody generation reservation differs.');
   const direct=request.adapter.kind==='v3-direct-disbursement-sol'&&request.phase==='disbursement';
   const allocation=(direct||request.adapter.kind==='v3-mint-automation'&&request.phase==='automation'||request.adapter.kind==='v3-reward-funding-sol'&&request.phase==='funding')
    &&request.sources.length===1&&request.sources[0].kind==='protected-v3-launch';
   if(allocation){
    const name=direct?'v3Direct':request.phase==='automation'?'mintAutomation':'v3Funding';
    assert(fresh.nativeSource[name]?.descriptor?.standard&&same(fresh.nativeSource[name].descriptor,row.quote.nativeSource[name]?.descriptor)
      &&same(fresh.nativeSource[name].terms,row.quote.nativeSource[name]?.terms));
    if(direct)assert(fresh.nativeSource[name].before.floor===row.quote.nativeSource[name].before.floor
      &&same(fresh.quote.rentItems,row.quote.quote.rentItems)&&fresh.quote.networkFeeLamports===row.quote.quote.networkFeeLamports);
   }
   const collection=request.adapter.kind==='pump-curve-sol-collection'&&request.phase==='collection'&&request.sources.length===1&&request.sources[0].kind==='protected-v3-launch';
   const trade=request.phase==='trade-referral'&&request.adapter.kind==='trade-referral-claim-v1'&&request.sources.length===1&&request.sources[0].kind==='app-trade-fee';
   const community=request.family==='community',g=owned.policy.generation;
   const {role,signer}=community?communityCustodyRole({generation:g,phase:request.phase})
    :{role:trade?'referral':collection?'keeper':'authority',signer:trade?g.appTradeFees.referralVault:collection?g.deployment.keeper:g.deployment.authority};
   if(community)requireCommunityInspection({request,quote:row.quote,fresh,signer});
   if(collection)assert(signer!==request.authority&&fresh.maximumAuthorityDebitLamports==='0'&&fresh.policy.keeper===signer&&fresh.payerLiabilities.length===1&&fresh.payerLiabilities[0].payer===signer);
   const settlement=request.adapter.kind==='v3-settlement-sol'&&request.phase==='settlement'&&request.sources.length===1&&request.sources[0].kind==='protected-v3-launch';
   const setup=request.adapter.kind==='reward-vault-v1'&&request.phase==='vault';
   const developer=request.family==='developer'&&request.adapter.kind==='developer-release-v1'&&request.phase==='release'
    &&request.sources.length===1&&request.sources[0].kind==='protected-v3-launch';
   if(developer){
    const original=row.quote.nativeSource.standardDeveloper;
    assert(original&&same(fresh.nativeSource.standardDeveloper,original)&&same(original.intent,request.adapter.input.intent)
     &&original.sourceHash===request.sources[0].sourceHash&&same(request.receivingWallets,[original.intent.creator])
     &&original.intent.payer===signer&&fresh.policy.developerRollingCapLamports==='20000000'&&fresh.policy.authorityFloorComparison==='gt'
     &&same(fresh.quote.rentItems,row.quote.quote.rentItems)&&fresh.quote.networkFeeLamports===row.quote.quote.networkFeeLamports,
     'Developer authority or original escrow differs.');
   }
   if(request.family==='paired'){
    requirePairedFundingEnabled(owned.context.env,request.adapter.input.intent.kind);
    requirePairedFundingQuote(row,fresh);
    assert(request.adapter.input.intent.authority===signer);
   }else if(trade){
    const claim=fresh.nativeSource.tradeReferral;
    assert(request.family==='reward'&&claim.vault===signer&&same(claim,row.quote.nativeSource.tradeReferral)&&fresh.activeGeneration&&row.quote.activeGeneration
     &&same(row.requiredSigners,[claim.wallet,signer])&&row.walletContributions.length===1&&row.walletContributions[0].publicKey===claim.wallet
     &&fresh.maximumAuthorityDebitLamports==='0'&&fresh.maximumWalletDebitLamports===row.quote.maximumWalletDebitLamports
     &&fresh.payerLiabilities.length===1&&fresh.payerLiabilities[0].payer===signer&&fresh.payerLiabilities[0].maximumDebitLamports===(claim.tokenProgram?'0':claim.amountRaw),'Exact funded trade claimant and referral liability required.');
   }else if(direct&&request.adapter.input.kind!=='operations'){
    const a=fresh.nativeSource.v3Direct.descriptor.allocation;
    assert(allocation&&request.family==='reward'&&fresh.activeGeneration&&row.quote.activeGeneration
      &&same(row.requiredSigners,[a.recipient,signer])&&row.walletContributions.length===1&&row.walletContributions[0].publicKey===a.recipient
      &&fresh.maximumWalletDebitLamports===row.quote.maximumWalletDebitLamports&&fresh.maximumWalletDebitLamports===fresh.quote.networkFeeLamports
      &&fresh.quote.feePayer===a.recipient&&fresh.maximumAuthorityDebitLamports===fresh.quote.authorityRentLamports);
   }else assert((community||developer||request.family==='reward'&&(allocation||collection||settlement||setup))&&same(row.requiredSigners,[signer])&&row.walletContributions.length===0&&row.quote.activeGeneration&&fresh.activeGeneration&&fresh.maximumWalletDebitLamports==='0'&&row.quote.maximumWalletDebitLamports==='0','Fixed authority-only custody inspection required.');
   assert(fresh.requestHash===row.requestHash&&fresh.economicHash===row.economicHash&&fresh.messageHash===row.messageHash&&fresh.messageBase64===row.messageBase64&&same(fresh.requiredSigners,row.requiredSigners)&&same(fresh.walletContributions,row.walletContributions),'Fresh custody request/message quote differs.');
   assert(same(fresh.policy,row.quote.policy)&&BigInt(fresh.maximumAuthorityDebitLamports)<=BigInt(row.maximumAuthorityDebitLamports),'Fresh custody maximum or fixed policy differs.');requireCustodyPayerCompatibility(row.quote.payerLiabilities,fresh.payerLiabilities);
   assert(Number.isSafeInteger(databaseNow)&&databaseNow>0&&metadata.filter(r=>r.reservationId===row.reservationId).length===1,'Actual complete custody metadata and database clock required.');
   const own=metadata.find(r=>r.reservationId===row.reservationId);assert(own.terminalSlot===null&&own.maximumAuthorityDebitLamports===row.maximumAuthorityDebitLamports&&same(own.payerLiabilities,row.quote.payerLiabilities),'Actual held custody metadata differs.');
   assert(!metadata.some(r=>r.reservationId!==row.reservationId&&r.resourceKey===request.resourceKey&&r.terminalSlot===null&&(fresh.policy.resourceMode!=='shared'||r.resourceMode!=='shared')),'Unresolved custody resource already reserved.');
   assert(fresh.balance.authority===request.authority&&fresh.balance.slot>=Math.max(0,...metadata.map(r=>r.terminalSlot||0)),'Fresh custody balance must include all native terminal slots.');
   // The own hold is already present in complete metadata. Charge it once,
   // retain every unresolved hold indefinitely, and use the saved maxima.
   requireCustodyPayerBudgets({liabilities:row.quote.payerLiabilities,balances:fresh.payerBalances,metadata,includeNew:false});
   if(p.operation==='custody-sign'){
    assert(p.signerPublicKey===signer&&!row.original&&!row.transport&&!(row.contributions||[]).length,'Initial custody authority signature opportunity unavailable.');
    if(ticket){const actual=row.signerInvocations||[];assert(actual.length===1&&same(actual[0],ticket.descriptor.invocation)&&actual[0].publicKey===signer&&actual[0].messageHash===row.messageHash&&actual[0].policyChecked===true&&actual[0].policy?.role===role&&actual[0].policy.signer===signer&&actual[0].policy.decision==='signed'&&actual[0].policy.messageHash===row.messageHash&&actual[0].policy.quoteHash===p.scope.quoteHash,'Actual expected custody authority invocation differs.');}
    else assert(!(row.signerInvocations||[]).length,'Prior custody signer invocation permits recovery only.');
   }else{
    const original=row.original;assert(original&&original.wireHash===p.wireHash,'Exact complete retained custody original required.');const signed=decodeCustodyWire(original.transactionBase64);assert(signed.messageHash===row.messageHash&&signed.wireHash===original.wireHash&&signed.message.toString('base64')===row.messageBase64&&same(signed.requiredSigners,row.requiredSigners)&&signed.signatures.length===row.requiredSigners.length&&same(signed.signatures,original.signatures)&&original.signature===signed.signatures[0].signature,'Retained custody original identity differs.');
    if(ticket)assert(row.transport?.status==='reserved'&&same(row.transport,ticket.descriptor.transport),'Actual expected reserved custody send slot differs.');else assert(!row.transport,'Prior custody transport permits recovery only.');
   }
   if(expected){for(const k of ['request','quote','messageHash','reservationId'])assert(same(row[k],expected[k]),'Custody inspection immutable original changed.');assert.equal(row.revision,expected.revision+(ticket?1:0),'Custody inspection stage changed beyond its exact own CAS.');}
   return{row,facts:{...view(row),requestHash:row.requestHash,quoteHash:custodyHash(row.quote),revision:row.revision,operation:p.operation,...(p.operation==='custody-sign'?{signerPublicKey:p.signerPublicKey}:{wireHash:p.wireHash,original:row.original}),databaseNow,freshNativeQuoteHash:custodyHash(fresh)}};
  };inspectionWork.add(inspect);return repo.inspectSourceAdmission({...p.scope,payerKeys:payerLocks(fresh,p.scope.authority)},inspect);
 }
 async function inspectSource(p,expected,ticket){
  primary();const fresh=requireCustodyNativeQuote(p.quote,{store,requestHash:p.scope.requestHash,messageHash:p.scope.messageHash});await generation.assertReleaseCurrent();primary();
  // Finish owner/FILE awaits first. The final SQL snapshot is protected by all
  // payer locks, and only synchronous ownership/pin checks follow it.
  const facts=await inspectHeld(p,fresh,expected,ticket);currentFile();return facts;
 }
 function archiveWriter(row){
  const locked={genesisHash:row.request.genesisHash,authority:row.request.authority,reservationId:row.reservationId},saved=structuredClone(row);
  const contributionCapability=(current,value)=>{const capability=Object.freeze({});contributions.set(capability,{repo,identity,descriptor:{...view(current),publicKey:value.publicKey,contribution:value}});return capability;};
  return Object.freeze({archiveContribution:input=>run('late-contribution',async()=>{
   const {publicKey,transactionBase64}=structuredClone(input),wire=decodeCustodyWire(transactionBase64);assert(wire.message.toString('base64')===saved.messageBase64&&same(wire.requiredSigners,saved.requiredSigners),'Exact reserved custody contribution required.');
   for(const prior of saved.walletContributions)assert(wire.signatures.some(s=>same(s,prior)),'Prior wallet contribution cannot change.');
   const signature=wire.signatures.find(s=>s.publicKey===publicKey);assert(signature,'Requested custody signer contribution absent.');
   const value={publicKey,signature:signature.signature,transactionBase64,messageHash:wire.messageHash,wireHash:wire.wireHash,requiredSigners:wire.requiredSigners,signatures:wire.signatures};
   const committed=await repo.transact(locked,transition('archive',({row:current})=>{
    assert(current?.messageHash===saved.messageHash&&current.signerInvocations?.some(s=>s.publicKey===publicKey),'Actual durable signer invocation required before contribution archive.');
    for(const sig of wire.signatures)assert(saved.walletContributions.some(s=>same(s,sig))||current.signerInvocations.some(s=>s.publicKey===sig.publicKey),'Unreserved custody signer contribution.');
    const prior=current.contributions?.find(c=>c.publicKey===publicKey);if(prior){assert(same(prior,value),'Custody signature contribution cannot change.');return{row:current};}
    current.contributions=[...(current.contributions||[]),value];current.revision++;return{row:current};
   }));const readback=requireCustodyRepositoryCommit(committed.receipt,repo),retained=readback.contributions.find(c=>c.publicKey===publicKey);assert(same(retained,value),'Custody contribution readback differs.');return{row:readback,contribution:contributionCapability(readback,retained)};
  }),archive:input=>run('late-original',async()=>{
   const original=structuredClone(input),wire=decodeCustodyWire(original.transactionBase64);assert(wire.message.toString('base64')===saved.messageBase64&&same(wire.requiredSigners,saved.requiredSigners)&&wire.signatures.length===wire.requiredSigners.length,'Complete exact custody original signatures required.');
   for(const prior of saved.walletContributions)assert(wire.signatures.some(s=>same(s,prior)),'Prior wallet contribution cannot change.');
   const value={transactionBase64:original.transactionBase64,messageHash:wire.messageHash,wireHash:wire.wireHash,signature:wire.signatures[0].signature,requiredSigners:wire.requiredSigners,signatures:wire.signatures};
   const committed=await repo.transact(locked,transition('archive',({row:current})=>{assert(current?.signing&&current.messageHash===saved.messageHash,'Captured custody original writer changed.');for(const contribution of current.contributions||[])assert(wire.signatures.some(s=>s.publicKey===contribution.publicKey&&s.signature===contribution.signature),'Full original must preserve every retained custody signature.');if(current.original){assert(same(current.original,value),'Custody signed original cannot change.');return{row:current};}current.original=value;current.revision++;return{row:current};}));
   const readback=requireCustodyRepositoryCommit(committed.receipt,repo);assert(same(readback.original,value),'Custody full original readback differs.');const capability=Object.freeze({});originals.set(capability,{repo,identity,descriptor:{...view(readback),original:readback.original}});return{row:readback,original:capability};
  })});
 }
 return Object.freeze({
  inspectSourceAdmission:p=>run('source-inspection',async()=>{
   const input=sourceInspectionInput(p),facts=await inspectSource(input);const value=Object.freeze({});inspections.set(value,{identity,repo,generation,check:currentFile,input,descriptor:facts});return value;
  }),
  revalidateSourceAdmission:p=>run('source-revalidation',async()=>{
   const input=exactData(p,['inspection','quote'],['invocation','transport']),saved=requireScoped(inspections,input.inspection,{store},'source admission inspection');assert(saved.repo===repo&&saved.generation===generation,'Custody inspection actual journal owner differs.');saved.check();
   assert(!(Object.hasOwn(input,'invocation')&&Object.hasOwn(input,'transport')),'One exact custody operation ticket required.');let ticket;
   if(Object.hasOwn(input,'invocation')){assert(saved.input.operation==='custody-sign','Custody inspection ticket operation differs.');ticket=requireScoped(invocations,input.invocation,{store,reservationId:saved.descriptor.reservationId,messageHash:saved.descriptor.messageHash,publicKey:saved.descriptor.signerPublicKey},'signer invocation');}
   if(Object.hasOwn(input,'transport')){assert(saved.input.operation==='custody-send','Custody inspection ticket operation differs.');ticket=requireScoped(transports,input.transport,{store,reservationId:saved.descriptor.reservationId,messageHash:saved.descriptor.messageHash,wireHash:saved.descriptor.wireHash},'transport reservation');}
   // Used tickets may prove the same committed stage during freshness checks;
   // only the existing consume functions control their one physical use.
   if(ticket)ticket.check();await inspectSource({...saved.input,quote:input.quote},saved.descriptor,ticket);return input.inspection;
  }),
  reserve:p=>run('reserve',async()=>{
   accepting();const request=structuredClone(p.request),quote=requireCustodyNativeQuote(p.quote,{store,requestHash:custodyHash(request)}),locked=scope(request,quote);let created=false;
   const committed=await repo.transact(locked,transition('reserve',({row,alias,metadata,databaseNow})=>{
    if(row){assert(row.economicHash===quote.economicHash&&row.messageHash===quote.messageHash,'Custody alias/original economic intent cannot change.');return{row};}
    assert(!alias,'Custody action already has a permanent original.');const floor=Math.max(0,...metadata.map(r=>r.terminalSlot||0));assert(quote.balance.slot>=floor,'Fresh balance must include all native terminal slots.');
    assert(!metadata.some(r=>r.resourceKey===request.resourceKey&&r.terminalSlot===null&&(quote.policy.resourceMode!=='shared'||r.resourceMode!=='shared')),'Unresolved custody resource already reserved.');
    requireCustodyPayerBudgets({liabilities:quote.payerLiabilities,balances:quote.payerBalances,metadata:replaceStandardLaunchHold(metadata,request,quote),includeNew:true});const amount=BigInt(quote.maximumAuthorityDebitLamports);
    requireCustodyCommunityMintBudget({request,policy:quote.policy,metadata,maximumDebitLamports:quote.maximumAuthorityDebitLamports});
    requireCustodyAgencyPriceBudget({budget:quote.policy.agencyPriceBudget,metadata,databaseNow});
    if(request.family==='developer'){const spent=metadata.filter(r=>r.family==='developer'&&(r.terminalSlot===null||r.terminalAt>=databaseNow-86400000)).reduce((n,r)=>n+BigInt(r.maximumAuthorityDebitLamports),0n);assert(spent+amount<=20000000n,'Developer rolling custody budget exhausted.');}
    const references=locked.aliasKeys.map(aliasKey=>({aliasKey,reservationId:locked.reservationId,generationId:request.generationId,family:request.family,intentId:request.intentId,intentHash:request.intentHash,phase:request.phase}));created=true;
    return{row:{version:1,reservationId:locked.reservationId,request,requestHash:quote.requestHash,economicHash:quote.economicHash,messageHash:quote.messageHash,messageBase64:quote.messageBase64,requiredSigners:quote.requiredSigners,walletContributions:quote.walletContributions,quote,maximumAuthorityDebitLamports:quote.maximumAuthorityDebitLamports,reservedAt:databaseNow,signing:{consumed:true,messageHash:quote.messageHash,reservedAt:databaseNow},...((request.family==='community'||request.family==='paired'&&request.phase==='funding')?{signerInvocations:[]}:{}),aliases:references,revision:1},aliases:references};
   }));
   const row=requireCustodyRepositoryCommit(committed.receipt,repo);accepting();let reservation;
   if(created){reservation=Object.freeze({});reservations.set(reservation,{identity,used:false,check:accepting,descriptor:view(row)});}
   return{row,...(reservation?{reservation}:{}),archiveWriter:archiveWriter(row)};
  }),
  readOriginal:p=>run('read',()=>repo.read(structuredClone(p))),
  assembleOriginal:p=>run('assemble-original',async()=>{
   const row=await repo.read(structuredClone(p));assert(row?.signing,'Actual retained custody reservation required.');if(row.original)return archiveWriter(row).archive({transactionBase64:row.original.transactionBase64});
   const wire=decodeCustodyWire(row.request.transactionBase64),known=new Map(),put=s=>{assert(!known.has(s.publicKey)||known.get(s.publicKey)===s.signature,'Retained custody signature contributions differ.');known.set(s.publicKey,s.signature);};
   assert(wire.messageHash===row.messageHash&&wire.message.toString('base64')===row.messageBase64&&same(wire.requiredSigners,row.requiredSigners),'Reserved original message changed.');wire.signatures.forEach(put);
   for(const retained of row.contributions||[]){const partial=decodeCustodyWire(retained.transactionBase64);assert(partial.messageHash===row.messageHash&&partial.wireHash===retained.wireHash&&same(partial.requiredSigners,row.requiredSigners)&&partial.signatures.some(s=>s.publicKey===retained.publicKey&&s.signature===retained.signature),'Actual retained signature contribution differs.');partial.signatures.forEach(put);}
   wire.transaction.signatures=wire.requiredSigners.map(publicKey=>{assert(known.has(publicKey),'Missing retained contribution; complete original unavailable.');return Uint8Array.from(bs58.decode(known.get(publicKey)));});
   return archiveWriter(row).archive({transactionBase64:Buffer.from(wire.transaction.serialize()).toString('base64')});
  }),
  beginSignerInvocation:p=>run('signer-invocation',async()=>{
   accepting();const {policy,...input}=p,{publicKey,...locked}=structuredClone(input);locked.payerKeys=[...(locked.payerKeys||[]),publicKey];let created=false;
   const committed=await repo.transact(locked,transition('invocation',({row,metadata,databaseNow})=>{
    assert(row?.signing&&row.requiredSigners.includes(publicKey)&&!row.walletContributions.some(s=>s.publicKey===publicKey),'Actual missing required custody signer, not an existing wallet contribution, required.');
    if(row.signerInvocations?.some(s=>s.publicKey===publicKey))return{row};assert(!row.original&&!row.terminal,'Retained original cannot acquire another signer invocation.');
    if(row.request.family==='paired'&&row.request.phase==='funding'&&row.quote.activeGeneration)
     assert(pairedSignerUninvoked(row),'Paired custody signer is not provably unused.');
    if(row.request.family==='community')assert(communitySignerUninvoked(row),'Community signer invocation cannot be established as unused.');
    let decision;if(row.quote.activeGeneration){const evaluate=row.request.adapter.kind==='agency-buyback-v1'&&publicKey===row.quote.policy.agencyPriceBudget?.priceSigner?evaluateCustodyPricePolicy:evaluateCustodyResidentPolicy;decision=evaluate(policy,{store,publicKey,reservationId:row.reservationId,messageHash:row.messageHash,quoteHash:custodyHash(row.quote),metadata,databaseNow});}else assert(policy===undefined,'Inactive engineering reservation cannot adopt resident policy.');
    row.signerInvocations=[...(row.signerInvocations||[]),{publicKey,messageHash:row.messageHash,startedAt:databaseNow,policyChecked:Boolean(decision),...(decision?{policy:decision}:{})}];row.revision++;created=true;return{row};
   }));const row=requireCustodyRepositoryCommit(committed.receipt,repo);accepting();let invocation;
   if(created){invocation=Object.freeze({});invocations.set(invocation,{identity,check:accepting,used:false,descriptor:{...view(row),publicKey,invocation:row.signerInvocations.find(s=>s.publicKey===publicKey)}});}
   return{row,...(invocation?{invocation}:{}),archiveWriter:archiveWriter(row)};
  }),
  recoverContribution:p=>run('contribution-recovery',async()=>{
   accepting();const {publicKey,...locked}=structuredClone(p),row=await repo.read(locked),value=row?.contributions?.find(c=>c.publicKey===publicKey);assert(value&&row.signerInvocations?.some(s=>s.publicKey===publicKey),'Actual retained custody signature contribution required.');const wire=decodeCustodyWire(value.transactionBase64);assert(wire.messageHash===row.messageHash&&wire.wireHash===value.wireHash&&wire.signatures.some(s=>s.publicKey===publicKey&&s.signature===value.signature));for(const prior of row.walletContributions)assert(wire.signatures.some(s=>same(s,prior)));const capability=Object.freeze({});contributions.set(capability,{repo,identity,descriptor:{...view(row),publicKey,contribution:value}});return{row,contribution:capability};
  }),
  captureArchiveWriter:p=>run('capture-archive',async()=>{accepting();const row=await repo.read(structuredClone(p));assert(row?.signing,'Actual saved custody reservation required.');return archiveWriter(row);}),
  recoverOriginal:p=>run('original-recovery',async()=>{accepting();const row=await repo.read(structuredClone(p));assert(row?.original,'Actual retained custody original required.');const wire=decodeCustodyWire(row.original.transactionBase64);assert(wire.messageHash===row.messageHash&&wire.wireHash===row.original.wireHash&&wire.signatures.length===wire.requiredSigners.length,'Retained custody original differs.');for(const prior of row.walletContributions)assert(wire.signatures.some(s=>same(s,prior)));const cap=Object.freeze({});originals.set(cap,{repo,identity,descriptor:{...view(row),original:row.original}});return{row,original:cap};}),
  reserveTransport:p=>run('transport-reservation',async()=>{
   accepting();const original=requireArchivedCustodyOriginal(p.original,{store}),fresh=requireCustodyNativeTransport(p.preflight,{store,reservationId:original.reservationId,messageHash:original.messageHash,wireHash:original.original.wireHash,signature:original.original.signature,quoteHash:custodyHash(original.quote)});let created=false;
   const committed=await repo.transact({genesisHash:original.genesisHash,authority:original.authority,reservationId:original.reservationId,payerKeys:payerLocks(original.quote,original.authority)},transition('transport',({row,metadata,databaseNow})=>{
    assert(row?.original&&same(row.original,original.original),'Actual retained custody original changed.');if(row.transport||row.terminal)return{row};
    assert(fresh.balance.authority===row.request.authority&&fresh.balance.slot>=Math.max(0,...metadata.map(r=>r.terminalSlot||0)),'Transport balance must include all native terminal slots.');
    requireCustodyPayerBudgets({liabilities:row.quote.payerLiabilities,balances:fresh.payerBalances,metadata,includeNew:false});
    if(row.quote.policy.agencyPriceBudget)assert(fresh.policy.agencyPriceBudget,'Actual price policy cannot disappear before transport.');requireCustodyAgencyPriceBudget({budget:fresh.policy.agencyPriceBudget,metadata,databaseNow,includeNew:false});
    row.transport={messageHash:row.messageHash,wireHash:row.original.wireHash,signature:row.original.signature,reservedAt:databaseNow,status:'reserved'};row.revision++;created=true;return{row};
   }));const row=requireCustodyRepositoryCommit(committed.receipt,repo);accepting();let permit;if(created){permit=Object.freeze({});transports.set(permit,{identity,check:accepting,used:false,descriptor:{...view(row),wireHash:row.original.wireHash,signature:row.original.signature,transport:row.transport}});}return{row,...(permit?{permit}:{})};
  }),
  recordTransportOutcome:p=>run('transport-outcome',async()=>{
   accepting();const saved=requireScoped(transports,p.permit,{store},'transport reservation'),descriptor=saved.descriptor;assert(saved.used&&['submitted','uncertain'].includes(p.outcome),'Consumed one-send reservation and exact outcome required.');if(p.outcome==='submitted')assert.equal(p.signature,descriptor.signature,'Transport acknowledgement signature differs.');
   const committed=await repo.transact({genesisHash:descriptor.genesisHash,authority:descriptor.authority,reservationId:descriptor.reservationId},transition('transport',({row})=>{assert(row?.transport&&same({...row.transport,status:descriptor.transport.status},descriptor.transport),'Permanent transport identity differs.');if(row.transport.status!=='reserved'){assert.equal(row.transport.status,p.outcome,'Transport outcome cannot change.');return{row};}row.transport.status=p.outcome;row.revision++;return{row};}));return requireCustodyRepositoryCommit(committed.receipt,repo);
  }),
  publishTerminal:p=>run('native-terminal',async()=>{
   accepting();const original=requireArchivedCustodyOriginal(p.original,{store}),proof=requireCustodyNativeTerminal(p.proof,{store,reservationId:original.reservationId,messageHash:original.messageHash,wireHash:original.original.wireHash,signature:original.original.signature});
   const committed=await repo.transact({genesisHash:original.genesisHash,authority:original.authority,reservationId:original.reservationId,payerKeys:payerLocks(original.quote,original.authority)},transition('terminal',({row,metadata,databaseNow})=>{
    assert(row?.original&&row.original.wireHash===proof.wireHash&&custodyHash(row.quote)===proof.quoteHash,'Native terminal belongs to a different custody quote/original.');
    assert(proof.authorityBalance.authority===row.request.authority&&proof.authorityBalance.slot>=Math.max(proof.transactionSlot,...metadata.map(r=>r.terminalSlot||0)),'Finalized custody balance must include every concurrent terminal slot.');
    for(const payer of row.quote.payerLiabilities)assert(proof.payerBalances?.some(b=>b.authority===payer.payer&&b.slot>=Math.max(proof.transactionSlot,...metadata.filter(r=>r.payerLiabilities?.some(p=>p.payer===payer.payer)||r.authority===payer.payer).map(r=>r.terminalSlot||0))),'Every custody payer needs a covering finalized native bank.');
    if(row.terminal){assert.equal(row.terminal.proofHash,proof.proofHash,'Native custody terminal cannot change.');return{row};}
    row.terminal={...proof,recordedAt:databaseNow};row.revision++;return{row};
   }));return requireCustodyRepositoryCommit(committed.receipt,repo);
  }),
  stop(){stopped=true;},async drain(){while(active.size)await Promise.allSettled([...active]);await repo.drain();}
 });
}
