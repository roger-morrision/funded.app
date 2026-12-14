import assert from 'node:assert/strict';
import {PublicKey,VersionedTransaction} from '@solana/web3.js';
import {requireGenerationBoundaryAdmission,generationBoundaryHash} from './devnet-generation-financial-boundary.mjs';
import {requireDevnetGenerationSourceIdentity,assertDevnetGenerationSourcePermit} from './devnet-generation-admission.mjs';
import {createGenerationRewardBoundary} from './devnet-generation-reward-boundary.mjs';
import {devnetGenerationDigest} from './devnet-generation-policy.mjs';
import {bonusQuoteAsset} from './daily-bonus-usd-score.mjs';

const evidenceOwners=new WeakMap(),observationOwners=new WeakMap(),checkpointOwners=new WeakMap();
const evidenceScope=evidence=>Object.fromEntries(['collections','trades','coverage','referralTrades','referralTradeCoverage'].map(name=>[name,evidence[name]||[]]));
export async function requireGenerationDailySource({generation,store,rewardStore,mint,operation='fund',intentId,intent,phase='acquire',messageHash,wireHash,source}){
 generation=requireGenerationBoundaryAdmission(generation);if(!generation)return null;
 source||={kind:'protected-v3-launch',mint:new PublicKey(mint).toBase58()};
 assert(['acquire','sign','send'].includes(phase),'Exact generation financial phase required.');
 if(phase!=='acquire')assert(/^[a-f0-9]{64}$/.test(messageHash||''),'Exact generation message required.');
 if(phase==='send')assert(/^[a-f0-9]{64}$/.test(wireHash||''),'Exact generation original wire required.');
 else assert(wireHash===undefined,'Wire scope is transport-only.');
 if(source.kind==='protected-v3-launch'&&['fund','payout','reward-setup','reward-cycle','reward-expiry','reward-cleanup'].includes(operation)){
  const boundary=createGenerationRewardBoundary({generation,applicationStore:store||rewardStore,rewardStore});
  const scope=await boundary.acquire({...intent,mint:source.mint},operation,{intentId,intentHash:generationBoundaryHash(intent)});
  if(phase!=='acquire')await boundary.current(scope,{phase,messageHash,wireHash});return scope;
 }
 const bindings={store:store||rewardStore,...(rewardStore?{rewardStore}:{})};generation.assertStoreBindings(bindings);await generation.assertReleaseCurrent();
 const request={source,operation,intentId,intentHash:generationBoundaryHash(intent),phase,...(messageHash?{messageHash}:{}),...(wireHash?{wireHash}:{})};
 const permit=await generation.requireSource(request);await assertDevnetGenerationSourcePermit({generation,permit,...bindings,...request});return permit;
}
export async function requireGenerationDailySources({sources=[],...options}){
 requireGenerationBoundaryAdmission(options.generation);
 // Check the complete immutable set before callers enter any mutation loop.
 const permits=[];for(const source of sources)permits.push(await requireGenerationDailySource({...options,mint:source.mint,intent:{...options.intent,source}}));return permits;
}
// Observation carriers authorize only an isolated checkpoint object. They are
// never SourcePermits and are not accepted by monetary snapshot or chain APIs.
function checkpointData(value,ancestors=new Set()){
 if(value===null||['undefined','string','number','boolean','bigint'].includes(typeof value))return;
 assert(typeof value==='object'&&(Array.isArray(value)||Object.getPrototypeOf(value)===Object.prototype||Object.getPrototypeOf(value)===null),'Isolated memory checkpoint seed requires plain data, never store methods.');
 assert(!ancestors.has(value),'Isolated memory checkpoint data cannot be cyclic.');ancestors.add(value);
 for(const descriptor of Object.values(Object.getOwnPropertyDescriptors(value))){assert(Object.hasOwn(descriptor,'value'),'Isolated memory checkpoint data cannot contain accessors.');checkpointData(descriptor.value,ancestors);}
 ancestors.delete(value);
}
export function createGenerationDailyCheckpoint(initialState={}){
 checkpointData(initialState);let state=structuredClone(initialState),pending=Promise.resolve();
 const read=async()=>{await pending;return structuredClone(state);};
 const write=fn=>{
  assert(typeof fn==='function','Memory checkpoint update requires its local mutation.');
  const result=pending.then(async()=>{const draft=structuredClone(state),value=await fn(draft);checkpointData(draft);state=structuredClone(draft);return structuredClone(value);});
  pending=result.then(()=>{},()=>{});return result;
 };
 const checkpointStore=Object.freeze({provisionalOnly:true,read,update:write,transaction:write});
 checkpointOwners.set(checkpointStore,{read,update:write,transaction:write});return checkpointStore;
}
function requireMemoryCheckpoint(checkpointStore){
 const owned=checkpointOwners.get(checkpointStore);assert(owned&&Object.isFrozen(checkpointStore),'Actual privately owned isolated memory checkpoint required.');
 for(const[name,method]of Object.entries(owned))assert.equal(checkpointStore[name],method,'Owned memory checkpoint method changed.');return owned;
}
export async function createGenerationDailyObservation(options={}){
 assert(!Object.hasOwn(options,'checkpointStore'),'Caller checkpoint registration is unsupported; use the isolated memory observation factory.');
 let{generation,store,rewardStore,initialState={}}=options;
 const checkpointStore=createGenerationDailyCheckpoint(initialState);
 const checkpoint=requireMemoryCheckpoint(checkpointStore);
 generation=requireGenerationBoundaryAdmission(generation);if(!generation)return Object.freeze({checkpointStore,observation:null});
 generation.assertStoreBindings({store,rewardStore});await generation.assertReleaseCurrent();
 assert.equal(requireMemoryCheckpoint(checkpointStore),checkpoint);generation.assertStoreBindings({store,rewardStore});
 const observation=Object.freeze({});observationOwners.set(observation,{generation,store,rewardStore,checkpointStore});return Object.freeze({checkpointStore,observation});
}
export async function assertGenerationDailyObservation({generation,observation,checkpointStore}){
 const checkpoint=requireMemoryCheckpoint(checkpointStore);
 generation=requireGenerationBoundaryAdmission(generation);if(!generation)return null;
 const owned=observationOwners.get(observation);assert(owned&&owned.generation===generation&&owned.checkpointStore===checkpointStore,'Actual generation observation binding required.');
 generation.assertStoreBindings({store:owned.store,rewardStore:owned.rewardStore});await generation.assertReleaseCurrent();
 assert.equal(requireMemoryCheckpoint(checkpointStore),checkpoint);generation.assertStoreBindings({store:owned.store,rewardStore:owned.rewardStore});return observation;
}
export async function inspectGenerationDailyFee({generation,quoteId,signature,quote,receipt}){
 generation=requireGenerationBoundaryAdmission(generation);if(!generation)return null;
 await generation.assertReleaseCurrent();const identity=await generation.inspectSource({source:{kind:'app-trade-fee',quoteId,signature}});
 const scope=requireDevnetGenerationSourceIdentity(identity);assert(scope.generation===generation&&scope.nativeSignature===signature,'Daily fee source belongs to another event.');
 if(quote!==undefined)assert.equal(devnetGenerationDigest(quote),identity.quoteHash,'Daily frozen quote differs from its actual native source.');
 if(receipt!==undefined)assert.equal(devnetGenerationDigest(receipt),identity.receiptHash,'Daily fee evidence differs from its actual native source receipt.');
 return{identity,source:identity.key,descriptor:{source:identity.key,sourceHash:scope.sourceHash,generationIdentityDigest:scope.generationIdentityDigest,nativeSignature:scope.nativeSignature,nativeSlot:scope.nativeSlot}};
}
export async function admitGenerationDailyEvidence({generation,store,rewardStore,evidence,intentId}){
 generation=requireGenerationBoundaryAdmission(generation);if(!generation)return null;
 const intent=evidenceScope(evidence);
 await requireGenerationDailySources({generation,store,rewardStore,sources:evidence.collections||[],operation:'fund',intentId,intent});
 for(const row of evidence.referralTrades||[]){
  const event=await inspectGenerationDailyFee({generation,quoteId:row.quoteId,signature:row.signature,quote:row.quote});
  assert.deepEqual(row.generationSource,event.descriptor,'Daily referral evidence requires its exact native event membership.');
  assert(row.mint===row.quote.mint&&row.trader===row.quote.trader&&row.blockTime===event.identity.native.blockTime&&row.finalized===true&&row.feeRaw===String(row.quote.feeRaw),'Daily score differs from its immutable native event.');
  assert.deepEqual(row.referralUpline,row.quote.upline.map(value=>value==null||value===PublicKey.default.toBase58()?null:value),'Daily score changed its frozen native upline.');
  if(row.quoteMint!==undefined)assert(row.quoteMint===row.quote.quoteMint&&row.quoteDecimals===row.quote.quoteDecimals,'Daily score changed its native fee denomination.');
  if(row.amountLamports!==undefined)assert.equal(bonusQuoteAsset(row.quote.quoteMint,'devnet').asset,'SOL','Daily lamport scoring cannot substitute a token fee asset.');
  await requireGenerationDailySource({generation,store,rewardStore,source:event.source,operation:'daily-referral-score',intentId,intent:{...intent,event:event.descriptor}});
 }
 const capability=Object.freeze({});evidenceOwners.set(capability,{generation,hash:generationBoundaryHash(intent)});return capability;
}
export function assertGenerationDailyEvidence({generation,generationEvidence,...evidence}){
 // Omitted dependency is the pure historical reconstruction used by native
 // snapshot verification. Its output grants no persistence or payout authority.
 if(generation===undefined)return;
 generation=requireGenerationBoundaryAdmission(generation);if(!generation)return;
 const owned=evidenceOwners.get(generationEvidence);assert(owned&&owned.generation===generation&&owned.hash===generationBoundaryHash(evidenceScope(evidence)),'Actual admitted generation Daily evidence required.');
}

// These maintained paired primitives have no owned pre-sign reservation and
// full-original archive capability yet. Keep their physical hooks explicit and
// refuse before signer access; source inspection must never enable this edge.
const producerUnavailable=()=>{throw Object.assign(new Error('Generation paired producer reservation and original archive capability is unsupported; signing and transport refused.'),{status:503,code:'DEVNET_GENERATION_PRODUCER_UNSUPPORTED'});};
export function generationDailyProducerContext({generation,connection,authority,...options}){
 generation=requireGenerationBoundaryAdmission(generation);if(!generation)return{connection,authority};
 const boundary=(phase,pins)=>requireGenerationDailySource({generation,...options,phase,...pins});
 const guardedAuthority={publicKey:authority.publicKey,remoteSign:async bytes=>{await boundary('sign',{messageHash:generationBoundaryHash(Buffer.from(bytes))});return producerUnavailable();}};
 const guardedConnection=new Proxy(connection,{get(target,name){
  if(name==='sendRawTransaction'||name==='sendTransaction')return async original=>{
   const wire=name==='sendTransaction'?Buffer.from(original.serialize()):Buffer.from(original),tx=VersionedTransaction.deserialize(wire);
   assert(Buffer.from(tx.serialize()).equals(wire),'Canonical generation original required.');
   await boundary('send',{messageHash:generationBoundaryHash(tx.message.serialize()),wireHash:generationBoundaryHash(wire)});return producerUnavailable();
  };
  const value=Reflect.get(target,name,target);return typeof value==='function'?value.bind(target):value;
 }});return{connection:guardedConnection,authority:guardedAuthority};
}
