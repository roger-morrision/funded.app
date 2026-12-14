// Fixed private setup admission. A source proof never substitutes for a
// separately consumed journal signer invocation or single transport ticket.
import assert from 'node:assert/strict';
import {isDeepStrictEqual as same} from 'node:util';
import {PublicKey} from '@solana/web3.js';
import {requireDevnetGenerationAdmission} from './devnet-generation-admission.mjs';
import {requireLaunchSetupContext,verifyRewardVaultSetupEligibility,requireRewardVaultSetupEligibility} from './custody-launch-setup-eligibility.mjs';
import {requireOwnedCustodyReservationRepository,requirePostgresStoreIdentity} from './postgres-store.mjs';
import {createCustodyReservationJournal,requireCustodySourceAdmissionInspection} from './custody-reservation-journal.mjs';
import {verifyCustodyNativeQuote,requireCustodyNativeQuote,custodyHash,decodeCustodyWire} from './custody-native-costs.mjs';
import {trackProcessOperation} from './process-lifecycle.mjs';
import {verifyCustodyNativeTransport,requireCustodyNativeTransport} from './custody-native-transport.mjs';
const proofs=new WeakMap(),hex=v=>typeof v==='string'&&/^[a-f0-9]{64}$/.test(v);
const unsupported=()=>{throw Object.assign(new Error('Devnet generation source adapter unsupported; only the fixed authority reward vault setup is available.'),{code:'DEVNET_GENERATION_ADAPTER_UNSUPPORTED',status:503});};
export function custodySourceData(value,required,optional=[]){
 assert(value&&Object.getPrototypeOf(value)===Object.prototype,'Exact custody source data required.');const d=Object.getOwnPropertyDescriptors(value),keys=Reflect.ownKeys(d);
 assert(required.every(k=>Object.hasOwn(d,k))&&keys.every(k=>typeof k==='string'&&[...required,...optional].includes(k)),'Exact custody source fields required.');
 const result={};for(const k of keys){assert(d[k].enumerable&&Object.hasOwn(d[k],'value'),'Custody source accessors or hidden fields refused.');result[k]=d[k].value;}return result;
}
export function snapshotCustodySourceRequest(value){
 const common=['source','operation','family','intentId','intentHash','phase','messageHash','reservationId','quoteHash'],input=custodySourceData(value,[],[...common,'signerPublicKey','wireHash']);
 if(!['custody-sign','custody-send'].includes(input.operation)||input.family!=='reward'||input.phase!=='vault')unsupported();
 const field=input.operation==='custody-sign'?'signerPublicKey':'wireHash',request=custodySourceData(input,[...common,field]),source=custodySourceData(request.source,['kind','mint']);if(source.kind!=='protected-v3-launch-setup')unsupported();
 assert(typeof source.mint==='string'&&String(new PublicKey(source.mint))===source.mint,'Exact custody setup mint required.');
 for(const k of ['intentHash','messageHash','reservationId','quoteHash',...(field==='wireHash'?[field]:[])])assert(hex(request[k]),'Exact custody source immutable hash required.');
 assert(typeof request.intentId==='string'&&request.intentId.length>0&&request.intentId.length<=256&&typeof request[field]==='string','Exact custody source intent and operation required.');
 return Object.freeze({...request,source:Object.freeze(source)});
}
export function createGenerationCustodySourceAdmission(options){
 const {context}=custodySourceData(options,['context']);requireLaunchSetupContext(context);
 const {store,policy,rewardStore}=context,g=policy.generation,identity=requirePostgresStoreIdentity(store),repository=requireOwnedCustodyReservationRepository(store);let journal,generationOwner;
 const check=generation=>{assert.equal(requireLaunchSetupContext(context),context);const owned=requireDevnetGenerationAdmission(generation);assert(owned.context===context&&owned.store===store&&owned.rewardStore===rewardStore&&!context.residentBootstrap&&!context.priceBootstrap,'Actual primary source admission owner differs.');assert.equal(requirePostgresStoreIdentity(store),identity);assert.equal(requireOwnedCustodyReservationRepository(store),repository);if(!journal){generationOwner=generation;journal=createCustodyReservationJournal({store,generation});}assert.equal(generation,generationOwner,'Actual primary source generation differs.');};
 async function inspect(generation,request,saved,ticket={}){
  check(generation);assert(!Object.hasOwn(request,'signerPublicKey')||request.signerPublicKey===g.deployment.authority,'Only actual authority source signer is supported.');
  const locked={genesisHash:g.genesisHash,authority:g.deployment.authority,reservationId:request.reservationId},row=await journal.readOriginal(locked);check(generation);
  assert(row?.request&&row.requestHash===custodyHash(row.request)&&row.quote.requestHash===row.requestHash&&custodyHash(row.quote)===request.quoteHash,'Actual retained custody source reservation or immutable quote differs.');
  const r=row.request,source=r.sources?.[0],descriptor=generation.publicDescriptor();
  assert(r.family==='reward'&&r.phase==='vault'&&r.adapter?.kind==='reward-vault-v1'&&r.sources.length===1&&source.kind==='protected-v3-launch-setup'&&source.mint===request.source.mint&&hex(source.sourceHash),'Fixed retained reward vault setup source differs.');
  for(const k of ['intentId','intentHash','phase','family'])assert.equal(r[k],request[k],'Retained custody source request differs.');assert.equal(row.messageHash,request.messageHash,'Retained custody source message differs.');
  assert(r.generationId===g.generationId&&r.generationIdentityDigest===descriptor.generationIdentityDigest&&r.genesisHash===g.genesisHash&&r.authority===g.deployment.authority,'Retained custody source generation differs.');
  const wire=decodeCustodyWire(r.transactionBase64);assert(wire.messageHash===row.messageHash&&same(wire.requiredSigners,[g.deployment.authority])&&wire.signatures.length===0&&same(row.requiredSigners,wire.requiredSigners)&&row.walletContributions.length===0,'Canonical unsigned authority-only source message required.');
  const pins={context,mint:source.mint,setupId:source.sourceHash},eligibility=await verifyRewardVaultSetupEligibility(pins);check(generation);const facts=requireRewardVaultSetupEligibility(eligibility,pins);
  const quote=await verifyCustodyNativeQuote({store,generation,request:r});check(generation);assert(quote,'Fresh actual custody setup quote unavailable.');
  const native=requireCustodyNativeQuote(quote,{store,requestHash:row.requestHash,messageHash:row.messageHash});assert(native.activeGeneration&&native.maximumWalletDebitLamports==='0'&&same(native.requiredSigners,[g.deployment.authority])&&same(native.nativeSource.setup,facts),'Fresh canonical custody setup eligibility differs.');
  if(request.operation==='custody-send'){
   const invocations=row.signerInvocations||[],invocation=invocations[0],decision=invocation?.policy;
   assert(invocations.length===1&&invocation.publicKey===g.deployment.authority&&invocation.messageHash===row.messageHash&&invocation.policyChecked===true&&decision?.role==='authority'&&decision.signer===g.deployment.authority&&decision.decision==='signed'&&decision.messageHash===row.messageHash&&decision.quoteHash===request.quoteHash,'Actual durable authority policy invocation required for setup transport.');
   assert(row.original?.wireHash===request.wireHash,'Exact archived custody source wire differs.');
   const original=await journal.recoverOriginal(locked);check(generation);const preflight=await verifyCustodyNativeTransport({store,generation,original:original.original});check(generation);assert(preflight,'Known or uncertain native original requires reconciliation; source transport preflight unavailable.');
   requireCustodyNativeTransport(preflight,{store,reservationId:row.reservationId,messageHash:row.messageHash,wireHash:row.original.wireHash,signature:row.original.signature,quoteHash:request.quoteHash});
  }
  const immutable={request:r,quote:row.quote,reservationId:row.reservationId,messageHash:row.messageHash,setup:facts};if(saved)assert(same(immutable,saved.immutable),'Retained custody source immutable identity differs.');
  const scope={...locked,requestHash:row.requestHash,messageHash:row.messageHash,quoteHash:request.quoteHash};
  // Finish release/FILE awaits before the journal's final complete metadata
  // check under payer locks. Only synchronous ownership checks follow it.
  const inspection=saved?await journal.revalidateSourceAdmission({inspection:saved.inspection,quote,...ticket}):await journal.inspectSourceAdmission({scope,quote,operation:request.operation,...(request.operation==='custody-sign'?{signerPublicKey:request.signerPublicKey}:{wireHash:request.wireHash})});
  check(generation);requireRewardVaultSetupEligibility(eligibility,pins);requireCustodySourceAdmissionInspection(inspection,{store,...scope,operation:request.operation});return{inspection,immutable};
 }
 return Object.freeze({
  issue({generation,request}){const input=snapshotCustodySourceRequest(request);return trackProcessOperation('generation-custody-source-issue',async()=>{const saved=await inspect(generation,input),proof=Object.freeze({});proofs.set(proof,{context,generation,request:input,...saved});return proof;});},
  revalidate(options){const {generation,proof,request,...ticket}=custodySourceData(options,['generation','proof','request'],['invocation','transport']),input=snapshotCustodySourceRequest(request),saved=proofs.get(proof);assert(saved&&saved.context===context&&saved.generation===generation&&same(saved.request,input),'Actual custody source permit request differs.');assert(Object.keys(ticket).length<=1&&(!Object.hasOwn(ticket,'invocation')||input.operation==='custody-sign')&&(!Object.hasOwn(ticket,'transport')||input.operation==='custody-send'),'Actual custody source operation ticket differs.');return trackProcessOperation('generation-custody-source-current',async()=>{await inspect(generation,input,saved,ticket);return true;});},
 });
}
