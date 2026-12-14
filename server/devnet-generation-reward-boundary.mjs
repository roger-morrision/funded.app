// Economic source admission is additional to every existing monetary proof.
// This module never grants SourcePermits or derives a source from its asset.
import assert from 'node:assert/strict';
import {PublicKey} from '@solana/web3.js';
import {AsyncLocalStorage} from 'node:async_hooks';
import {allocationAuditHash} from './allocation-audit-hash.mjs';
import {requireGenerationBoundaryAdmission,generationFinancialBoundarySelected} from './devnet-generation-financial-boundary.mjs';
import {assertDevnetGenerationSourcePermit,assertDevnetGenerationRegistrationSetupPermit} from './devnet-generation-admission.mjs';

const scopes=new WeakMap(),originals=new WeakMap(),fundingEvidence=new WeakMap(),stores=new WeakMap();
const failure=(message,code)=>Object.assign(Error(message),{status:503,statusCode:503,code});
const plain=value=>JSON.parse(JSON.stringify(value,(_key,v)=>typeof v==='bigint'?String(v):v));
const hash=value=>allocationAuditHash(plain(value));
const operations=['fund','payout','reward-setup','reward-cycle','reward-expiry','reward-cleanup'];
export function rewardGenerationSources(subject){
 const all=[subject?.mint];
 for(const group of [subject,subject?.batch,subject?.xClaim])for(const name of ['sources','fundingSources','managedSources'])if(group?.[name]!==undefined){assert(Array.isArray(group[name]),'Complete generation reward source list required.');for(const item of group[name]){
  assert(item&&typeof item==='object'&&!Array.isArray(item),'Complete generation reward source row required.');
  if(item.source&&typeof item.source==='object'){
   assert.equal(item.source.kind,'protected-v3-launch');if(item.mint!==undefined)assert.equal(item.mint,item.source.mint,'Contradictory reward source mints.');all.push(item.source.mint);
  }
  else if(item.mint!==undefined)all.push(item.mint);
  else assert(typeof item.source==='string'&&item.source.length>0&&typeof subject.mint==='string','Native receipt must retain its fixed economic source mint.');
 }}
 const sources=[];for(const mint of all){assert(typeof mint==='string'&&new PublicKey(mint).toBase58()===mint,'Explicit economic reward source mint required.');if(!sources.some(s=>s.mint===mint))sources.push({kind:'protected-v3-launch',mint});}
 return sources;
}
export function createGenerationRewardBoundary({generation,applicationStore,rewardStore}={}){
 function begin(){
  try{const selected=requireGenerationBoundaryAdmission(generation);if(!selected)return null;selected.assertStoreBindings({store:applicationStore,...(rewardStore?{rewardStore}:{})});return selected;}
  catch(error){throw Object.assign(error,{status:503,statusCode:503});}
 }
 const selected=()=>generationFinancialBoundarySelected(generation);
 async function acquire(subject,operation,{generationPermit,intentId,intentHash,registrationSetupPermit,allowRegistrationSetup=false}={}){
  const owner=begin();if(!owner)return null;assert(operations.includes(operation),'Unknown generation reward operation.');
  const sources=rewardGenerationSources(subject),bindings={store:applicationStore,...(rewardStore?{rewardStore}:{})};
  if(registrationSetupPermit!==undefined){
   assert(allowRegistrationSetup&&operation==='reward-setup','Only reward vault initialization may use registration setup.');assert.equal(sources.length,1);
   const request={generation:owner,permit:registrationSetupPermit,...bindings,mint:sources[0].mint,phase:'acquire',registrationIntentHash:intentHash||hash(subject)};
   await assertDevnetGenerationRegistrationSetupPermit(request);const token=Object.freeze({});scopes.set(token,{owner,sources,bindings,operation,subject:plain(subject),registrationSetupPermit,request});return token;
  }
  if(scopes.has(generationPermit)){
   const prior=scopes.get(generationPermit);assert(prior.owner===owner&&prior.bindings.store===applicationStore&&prior.bindings.rewardStore===rewardStore,'Generation reward scope store differs.');
   assert(!prior.registrationSetupPermit||allowRegistrationSetup,'Registration setup cannot authorize reserves, funding or payouts.');
   assert(sources.every(s=>prior.sources.some(p=>p.mint===s.mint)),'Inherited reward scope changed its economic source.');
   assert(prior.operation===operation||operation==='reward-setup'&&['fund','reward-cycle','payout'].includes(prior.operation),'Inherited reward operation differs.');
   await current(generationPermit);return generationPermit;
  }
  await owner.assertReleaseCurrent();const request={...(sources.length===1?{source:sources[0]}:{sources}),operation,phase:'acquire',intentId:String(intentId||subject.id||`reward:${operation}:${subject.mint}`),intentHash:intentHash||hash(subject)};
  const permit=generationPermit||await owner.requireSource(request);await assertDevnetGenerationSourcePermit({generation:owner,permit,...request,...bindings});
  const token=Object.freeze({});scopes.set(token,{owner,sources,bindings,operation,subject:plain(subject),request,permit});return token;
 }
 async function current(token,{phase='acquire',messageHash,wireHash}={}){
  if(token===null){assert(!begin(),'A selected reward source cannot omit its scope.');return null;}
  const scope=scopes.get(token);assert(scope&&scope.owner===begin(),'Actual privately scoped generation reward permit required.');
  if(scope.registrationSetupPermit){await assertDevnetGenerationRegistrationSetupPermit({...scope.request,phase,...(messageHash?{messageHash}:{}),...(wireHash?{wireHash}:{})});return token;}
  const request={...scope.request,phase,...(messageHash?{messageHash}:{}),...(wireHash?{wireHash}:{})};
  if(phase!=='acquire')assert(/^[a-f0-9]{64}$/.test(messageHash||''),'Exact reward message hash required.');if(phase==='send')assert(/^[a-f0-9]{64}$/.test(wireHash||''),'Exact archived reward wire hash required.');
  await scope.owner.assertReleaseCurrent();const permit=phase==='acquire'?scope.permit:await scope.owner.requireSource(request);
  await assertDevnetGenerationSourcePermit({generation:scope.owner,permit,...request,...scope.bindings});return token;
 }
 return Object.freeze({begin,selected,acquire,current});
}
// These private registries intentionally have NO public grant constructor.
// Existing callbacks/labels do not establish durable presign/archive ownership.
// A real actual-store producer must be integrated before active fresh transport
// or standalone funded-event publication can be admitted.
export function requireGenerationRewardOriginal(value){const owned=originals.get(value);if(!owned)throw failure('Generation reward transport needs an actual owned pre-sign reservation and captured original archive producer.','DEVNET_GENERATION_REWARD_ORIGINAL_UNSUPPORTED');return owned;}
export function requireGenerationRewardFundingEvidence(value){const owned=fundingEvidence.get(value);if(!owned)throw failure('Generation reward entitlement needs its native managed-funding/event producer; caller funding labels are unsupported.','DEVNET_GENERATION_REWARD_FUNDING_UNSUPPORTED');return owned;}
export async function guardedGenerationRewardSend({boundary,scope,original,legacySend}){
 if(!boundary.selected())return legacySend();await boundary.current(scope);requireGenerationRewardOriginal(original);
 throw failure('Generation reward original producer transport is not integrated.','DEVNET_GENERATION_REWARD_ORIGINAL_UNSUPPORTED');
}
export const capturedGenerationRewardStore=store=>stores.get(store)?.base||store;
export function generationScopedRewardStore(store,boundary,scope){
 if(scope===null)return store;const base=capturedGenerationRewardStore(store),owned=scopes.get(scope);
 assert(owned&&(base===owned.bindings.store||base===owned.bindings.rewardStore),'Actual captured reward execution store required.');
 const wrapped={...store};
 for(const method of ['transaction','update'])if(typeof base[method]==='function')wrapped[method]=async mutator=>{
  await boundary.current(scope);return base[method](async(...args)=>{await boundary.current(scope);const result=await mutator(...args);await boundary.current(scope);return result;});
 };
 stores.set(wrapped,{base});return Object.freeze(wrapped);
}
export function createGenerationRewardStoreCoordinator({store,boundary}){
 const base=capturedGenerationRewardStore(store),context=new AsyncLocalStorage(),wrapped={...store};
 for(const method of ['transaction','update'])if(typeof base[method]==='function')wrapped[method]=async mutator=>{
  if(!boundary.selected())return base[method](mutator);
  const scope=context.getStore();assert(scope,'Unscoped generation reward mutation is unavailable.');
  await boundary.current(scope);return base[method](async(...args)=>{await boundary.current(scope);const result=await mutator(...args);await boundary.current(scope);return result;});
 };
 stores.set(wrapped,{base});
 return Object.freeze({store:Object.freeze(wrapped),async run(subject,operation,work,options){
  boundary.begin();if(!boundary.selected())return work();const value=typeof subject==='function'?await subject():subject;
  const scope=await boundary.acquire(value,operation,options);return context.run(scope,work);
 }});
}
export function rewardStateSubject(state,id){
 const members=[...Object.values(state.programs||{}),...Object.values(state.schedules||{}),...Object.values(state.rewardPools||{}),...Object.values(state.fundingRequests||{})];
 return{id,mint:members[0]?.mint,sources:members};
}
