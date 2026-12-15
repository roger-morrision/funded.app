// Fixed private setup admission. A source proof never substitutes for a
// separately consumed journal signer invocation or single transport ticket.
import assert from 'node:assert/strict';
import {communityCustodyRole,isCustodyCommunityKind,requireCommunityInspection} from './custody-native-community-adapter.mjs';
import {isDeepStrictEqual as same} from 'node:util';
import {PublicKey} from '@solana/web3.js';
import {requireDevnetGenerationAdmission} from './devnet-generation-admission.mjs';
import {requireLaunchSetupContext,verifyRewardVaultSetupEligibility,requireRewardVaultSetupEligibility} from './custody-launch-setup-eligibility.mjs';
import {requireOwnedCustodyReservationRepository,requirePostgresStoreIdentity} from './postgres-store.mjs';
import {createCustodyReservationJournal,requireCustodySourceAdmissionInspection} from './custody-reservation-journal.mjs';
import {verifyCustodyNativeQuote,requireCustodyNativeQuote,custodyHash,decodeCustodyWire} from './custody-native-costs.mjs';
import {requirePairedFundingSource,requirePairedFundingQuote} from './custody-paired-source.mjs';
import {trackProcessOperation} from './process-lifecycle.mjs';
import {verifyCustodyNativeTransport,requireCustodyNativeTransport} from './custody-native-transport.mjs';
const proofs=new WeakMap(),hex=v=>typeof v==='string'&&/^[a-f0-9]{64}$/.test(v);
const unsupported=()=>{throw Object.assign(new Error('Devnet generation source adapter unsupported for this fixed custody operation.'),{code:'DEVNET_GENERATION_ADAPTER_UNSUPPORTED',status:503});};
export function custodySourceData(value,required,optional=[]){
 assert(value&&Object.getPrototypeOf(value)===Object.prototype,'Exact custody source data required.');const d=Object.getOwnPropertyDescriptors(value),keys=Reflect.ownKeys(d);
 assert(required.every(k=>Object.hasOwn(d,k))&&keys.every(k=>typeof k==='string'&&[...required,...optional].includes(k)),'Exact custody source fields required.');
 const result={};for(const k of keys){assert(d[k].enumerable&&Object.hasOwn(d[k],'value'),'Custody source accessors or hidden fields refused.');result[k]=d[k].value;}return result;
}
export function snapshotCustodySourceRequest(value){
 const common=['source','operation','family','intentId','intentHash','phase','messageHash','reservationId','quoteHash'],input=custodySourceData(value,[],[...common,'signerPublicKey','wireHash']);
 const community=input.family==='community'&&['approve','open','deliver','close'].includes(input.phase);
 const paired=input.family==='paired'&&input.phase==='funding'&&input.intentId===input.intentHash;
 const developer=input.family==='developer'&&input.phase==='release';
 const reward=input.family==='reward'&&['vault','settlement','collection','automation','funding','disbursement','trade-referral'].includes(input.phase);
 if(!['custody-sign','custody-send'].includes(input.operation)||!(paired||community||developer||reward))unsupported();
 const field=input.operation==='custody-sign'?'signerPublicKey':'wireHash',request=custodySourceData(input,[...common,field]),trade=input.phase==='trade-referral',source=custodySourceData(request.source,trade?['kind','quoteId','signature']:['kind','mint']);
 if(trade){
  assert(source.kind==='app-trade-fee'&&/^[a-f0-9-]{36}$/.test(source.quoteId)&&/^[1-9A-HJ-NP-Za-km-z]{64,88}$/.test(source.signature),'Exact original trade event required.');
 }else{
 if(source.kind!==(input.phase!=='vault'?'protected-v3-launch':'protected-v3-launch-setup'))unsupported();
 assert(typeof source.mint==='string'&&String(new PublicKey(source.mint))===source.mint,'Exact custody setup mint required.');
 }
 for(const k of ['intentHash','messageHash','reservationId','quoteHash',...(field==='wireHash'?[field]:[])])assert(hex(request[k]),'Exact custody source immutable hash required.');
 assert(typeof request.intentId==='string'&&request.intentId.length>0&&request.intentId.length<=256&&typeof request[field]==='string','Exact custody source intent and operation required.');
 return Object.freeze({...request,source:Object.freeze(source)});
}
export function createGenerationCustodySourceAdmission(options){
 const {context}=custodySourceData(options,['context']);requireLaunchSetupContext(context);
 const {store,policy,rewardStore}=context,g=policy.generation,identity=requirePostgresStoreIdentity(store),repository=requireOwnedCustodyReservationRepository(store);let journal,generationOwner;
 const check=generation=>{assert.equal(requireLaunchSetupContext(context),context);const owned=requireDevnetGenerationAdmission(generation);assert(owned.context===context&&owned.store===store&&owned.rewardStore===rewardStore&&!context.residentBootstrap&&!context.priceBootstrap,'Actual primary source admission owner differs.');assert.equal(requirePostgresStoreIdentity(store),identity);assert.equal(requireOwnedCustodyReservationRepository(store),repository);if(!journal){generationOwner=generation;journal=createCustodyReservationJournal({store,generation});}assert.equal(generation,generationOwner,'Actual primary source generation differs.');};
 async function inspect(generation,request,saved,ticket={}){
  const trade=request.phase==='trade-referral',collection=request.phase==='collection',community=request.family==='community';
  const {role,signer}=community?communityCustodyRole({generation:g,phase:request.phase})
   :{role:trade?'referral':collection?'keeper':'authority',signer:trade?g.appTradeFees.referralVault:collection?g.deployment.keeper:g.deployment.authority};
  check(generation);assert(!Object.hasOwn(request,'signerPublicKey')||request.signerPublicKey===signer,'Only the fixed generation role signer is supported.');
  const locked={genesisHash:g.genesisHash,authority:g.deployment.authority,reservationId:request.reservationId},row=await journal.readOriginal(locked);check(generation);
  assert(row?.request&&row.requestHash===custodyHash(row.request)&&row.quote.requestHash===row.requestHash&&custodyHash(row.quote)===request.quoteHash,'Actual retained custody source reservation or immutable quote differs.');
  const r=row.request,source=r.sources?.[0],descriptor=generation.publicDescriptor();
  const paired=request.family==='paired';
  const direct=request.phase==='disbursement',allocation=paired?null:direct?'v3-direct-disbursement-sol':request.phase==='automation'?'v3-mint-automation':request.phase==='funding'?'v3-reward-funding-sol':null;
  const settlement=request.phase==='settlement',developer=request.family==='developer'&&request.phase==='release';
  if(paired)assert(r.family==='paired'&&r.adapter.kind==='paired-phase-v1'&&hex(source.sourceHash)&&same(r.sources,[{...request.source,sourceHash:source.sourceHash}]),'Exact paired protected source required.');
  else if(trade)assert(r.family==='reward'&&r.adapter.kind==='trade-referral-claim-v1'&&hex(source.sourceHash)&&same(r.sources,[{...request.source,sourceHash:source.sourceHash}]),'Exact funded trade source required.');
  else if(community)assert(isCustodyCommunityKind(r.adapter.kind)&&hex(source.sourceHash)
    &&same(r.sources,[{...request.source,sourceHash:source.sourceHash}]),'Exact community launch source required.');
  else if(developer)assert(r.family==='developer'&&r.adapter?.kind==='developer-release-v1'&&hex(source.sourceHash)
    &&same(r.sources,[{...request.source,sourceHash:source.sourceHash}])&&same(r.receivingWallets,[r.adapter.input.intent.creator]),'Exact Standard developer source required.');
  else assert(r.family==='reward'&&r.adapter?.kind===(allocation??(collection?'pump-curve-sol-collection':settlement?'v3-settlement-sol':'reward-vault-v1'))&&r.sources.length===1&&source.kind===request.source.kind&&source.mint===request.source.mint&&hex(source.sourceHash),'Fixed retained custody source differs.');
  for(const k of ['intentId','intentHash','phase','family'])assert.equal(r[k],request[k],'Retained custody source request differs.');assert.equal(row.messageHash,request.messageHash,'Retained custody source message differs.');
  assert(r.generationId===g.generationId&&r.generationIdentityDigest===descriptor.generationIdentityDigest&&r.genesisHash===g.genesisHash&&r.authority===g.deployment.authority,'Retained custody source generation differs.');
  const wire=decodeCustodyWire(r.transactionBase64);
  if(paired){
   assert(wire.messageHash===row.messageHash&&same(wire.requiredSigners,[r.adapter.input.intent.wallet,signer])
    &&same(row.requiredSigners,wire.requiredSigners)&&wire.signatures.length===1&&same(row.walletContributions,wire.signatures));
  }else if(trade){
   const facts=row.quote.nativeSource.tradeReferral;
   assert(facts?.vault===signer&&facts.sourceHash===source.sourceHash&&wire.messageHash===row.messageHash&&same(wire.requiredSigners,[facts.wallet,signer])
    &&wire.signatures.length===1&&wire.signatures[0].publicKey===facts.wallet&&same(row.walletContributions,wire.signatures),'Retained claimant signature differs.');
  }else if(direct&&r.adapter.input.kind!=='operations'){
   const a=row.quote.nativeSource.v3Direct.descriptor.allocation;
   assert(wire.messageHash===row.messageHash&&same(wire.requiredSigners,[a.recipient,signer])&&same(row.requiredSigners,wire.requiredSigners)
    &&wire.signatures.length===1&&wire.signatures[0].publicKey===a.recipient&&same(row.walletContributions,wire.signatures));
  }else assert(wire.messageHash===row.messageHash&&same(wire.requiredSigners,[signer])&&wire.signatures.length===0&&same(row.requiredSigners,wire.requiredSigners)&&row.walletContributions.length===0,'Canonical unsigned authority-only source message required.');
  const pins={context,mint:source.mint,setupId:source.sourceHash},eligibility=paired||community||developer||trade||allocation||collection||settlement?null:await verifyRewardVaultSetupEligibility(pins);check(generation);
  const allocationKey=direct?'v3Direct':request.phase==='automation'?'mintAutomation':'v3Funding';
  if(allocation&&!row.quote.nativeSource[allocationKey]?.descriptor?.standard)unsupported();
  const facts=paired?await requirePairedFundingSource(context,row):community?row.quote.nativeSource.managed:developer?row.quote.nativeSource.standardDeveloper:trade?row.quote.nativeSource.tradeReferral:allocation?row.quote.nativeSource[allocationKey]:collection?row.quote.nativeSource.pumpCollection:settlement?row.quote.nativeSource.v3Settlement:requireRewardVaultSetupEligibility(eligibility,pins);
  const quote=await verifyCustodyNativeQuote({store,generation,request:r});check(generation);assert(quote,'Fresh actual custody setup quote unavailable.');
  const native=requireCustodyNativeQuote(quote,{store,requestHash:row.requestHash,messageHash:row.messageHash});
  if(paired)requirePairedFundingQuote(row,native);
  else if(trade)assert(native.activeGeneration&&native.maximumAuthorityDebitLamports==='0'&&same(native.requiredSigners,[facts.wallet,signer])&&same(native.nativeSource.tradeReferral,facts),'Current native trade referral differs.');
  else if(direct&&r.adapter.input.kind!=='operations')assert(native.activeGeneration&&same(native.requiredSigners,[facts.descriptor.allocation.recipient,signer])
    &&same(native.walletContributions,row.walletContributions)&&native.maximumWalletDebitLamports===row.quote.maximumWalletDebitLamports);
  else assert(native.activeGeneration&&native.maximumWalletDebitLamports==='0'&&same(native.requiredSigners,[signer]),'Fresh canonical authority-only custody source required.');
  if(community)requireCommunityInspection({request:r,quote:row.quote,fresh:native,signer});
  else if(developer){
   assert(facts&&facts.sourceHash===source.sourceHash&&same(facts.intent,r.adapter.input.intent)
    &&same(native.nativeSource.standardDeveloper,facts),'Finalized Standard developer source changed.');
  }else if(allocation){
   const refreshed=native.nativeSource[allocationKey];
   assert(refreshed?.descriptor?.standard&&refreshed.descriptor.sourceHash===source.sourceHash
    &&same(facts.descriptor,refreshed.descriptor)&&same(facts.terms,refreshed.terms),'Standard allocation terms changed.');
  }else if(collection){
   assert(native.maximumAuthorityDebitLamports==='0'&&same(native.nativeSource.pumpCollection,facts)
     &&facts.pins.keeper===signer&&facts.sourceHash===source.sourceHash,'Keeper collection source or position changed.');
  }else if(settlement){
   const fresh=native.nativeSource.v3Settlement;
   assert(fresh&&same(fresh.source,facts.source)&&same(fresh.before.position,facts.before.position)
     &&same(fresh.before.categoryLamports,facts.before.categoryLamports)&&same(fresh.before.allocation,facts.before.allocation),'Fixed settlement position or beneficiary changed.');
  }else if(!paired&&!trade)assert(same(native.nativeSource.setup,facts),'Fresh canonical custody setup eligibility differs.');
  if(request.operation==='custody-send'){
   const invocations=row.signerInvocations||[],invocation=invocations[0],decision=invocation?.policy;
   assert(invocations.length===1&&invocation.publicKey===signer&&invocation.messageHash===row.messageHash&&invocation.policyChecked===true&&decision?.role===role&&decision.signer===signer&&decision.decision==='signed'&&decision.messageHash===row.messageHash&&decision.quoteHash===request.quoteHash,'Actual durable authority policy invocation required for setup transport.');
   assert(row.original?.wireHash===request.wireHash,'Exact archived custody source wire differs.');
   const original=await journal.recoverOriginal(locked);check(generation);const preflight=await verifyCustodyNativeTransport({store,generation,original:original.original});check(generation);assert(preflight,'Known or uncertain native original requires reconciliation; source transport preflight unavailable.');
   requireCustodyNativeTransport(preflight,{store,reservationId:row.reservationId,messageHash:row.messageHash,wireHash:row.original.wireHash,signature:row.original.signature,quoteHash:request.quoteHash});
  }
  const immutable={request:r,quote:row.quote,reservationId:row.reservationId,messageHash:row.messageHash,setup:facts};if(saved)assert(same(immutable,saved.immutable),'Retained custody source immutable identity differs.');
  const scope={...locked,requestHash:row.requestHash,messageHash:row.messageHash,quoteHash:request.quoteHash};
  // Finish release/FILE awaits before the journal's final complete metadata
  // check under payer locks. Only synchronous ownership checks follow it.
  const inspection=saved?await journal.revalidateSourceAdmission({inspection:saved.inspection,quote,...ticket}):await journal.inspectSourceAdmission({scope,quote,operation:request.operation,...(request.operation==='custody-sign'?{signerPublicKey:request.signerPublicKey}:{wireHash:request.wireHash})});
  check(generation);if(!paired&&!community&&!developer&&!trade&&!allocation&&!settlement&&!collection)requireRewardVaultSetupEligibility(eligibility,pins);requireCustodySourceAdmissionInspection(inspection,{store,...scope,operation:request.operation});return{inspection,immutable};
 }
 return Object.freeze({
  issue({generation,request}){const input=snapshotCustodySourceRequest(request);return trackProcessOperation('generation-custody-source-issue',async()=>{const saved=await inspect(generation,input),proof=Object.freeze({});proofs.set(proof,{context,generation,request:input,...saved});return proof;});},
  revalidate(options){const {generation,proof,request,...ticket}=custodySourceData(options,['generation','proof','request'],['invocation','transport']),input=snapshotCustodySourceRequest(request),saved=proofs.get(proof);assert(saved&&saved.context===context&&saved.generation===generation&&same(saved.request,input),'Actual custody source permit request differs.');assert(Object.keys(ticket).length<=1&&(!Object.hasOwn(ticket,'invocation')||input.operation==='custody-sign')&&(!Object.hasOwn(ticket,'transport')||input.operation==='custody-send'),'Actual custody source operation ticket differs.');return trackProcessOperation('generation-custody-source-current',async()=>{await inspect(generation,input,saved,ticket);return true;});},
 });
}
