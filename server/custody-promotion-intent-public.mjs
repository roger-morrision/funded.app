// Readonly public projection of an already retained private intent. This is
// ordinary frozen data, never an outbox, posting or financial capability.
import assert from 'node:assert/strict';
import {isDeepStrictEqual as same} from 'node:util';
import {PublicKey} from '@solana/web3.js';
import {requireDevnetGenerationCustodyResident} from './devnet-generation-custody.mjs';
import {createCustodyPromotionBillingSource} from './custody-promotion-billing-source.mjs';
import {devnetGenerationDigest as hash} from './devnet-generation-policy.mjs';
import {allocationAuditHash} from './allocation-audit-hash.mjs';
import {normalizeXPostEvent} from './x-post-store.mjs';
import {SOLANA_GENESIS} from '../solana-network.js';

const hex=v=>typeof v==='string'&&/^[a-f0-9]{64}$/.test(v),kind='agency-promotion-billing-intent-v1';
function fields(value,required,allowed=required){
 assert(value&&Object.getPrototypeOf(value)===Object.prototype,'Exact public promotion intent input required.');const d=Object.getOwnPropertyDescriptors(value),names=Reflect.ownKeys(d);
 assert(names.every(k=>typeof k==='string'&&allowed.includes(k)&&d[k].enumerable&&Object.hasOwn(d[k],'value'))&&required.every(k=>Object.hasOwn(d,k)),'Exact public promotion intent fields required; accessors refused.');return Object.fromEntries(required.map(k=>[k,d[k].value]));
}
function publicData(value){
 let nodes=0;const seen=new Set(),visit=(v,depth=0)=>{
  assert(++nodes<=4096&&depth<12,'Bounded public intent event required.');if(v===null||typeof v==='boolean')return v;
  if(typeof v==='string'){assert(v.length<=16384,'Bounded public intent strings required.');return v;}if(typeof v==='number'){assert(Number.isFinite(v));return v;}
  const array=Array.isArray(v);assert(v&&typeof v==='object'&&Object.getPrototypeOf(v)===(array?Array.prototype:Object.prototype)&&!seen.has(v),'Plain acyclic public intent data required.');seen.add(v);
  const d=Object.getOwnPropertyDescriptors(v),names=Reflect.ownKeys(d);assert(names.length<=512);const item=k=>{assert(d[k]?.enumerable&&Object.hasOwn(d[k],'value'),'Public intent event accessors refused.');return visit(d[k].value,depth+1);};
  const out=array?(assert(names.length===d.length.value+1),Array.from({length:d.length.value},(_,n)=>item(n))):Object.fromEntries(names.map(k=>{assert(typeof k==='string');return[k,item(k)];}));seen.delete(v);return out;
 };const out=visit(value);assert(Buffer.byteLength(JSON.stringify(out))<=32768,'Public event byte bound exceeded.');return out;
}
function canonicalKey(value){assert(typeof value==='string'&&String(new PublicKey(value))===value&&value!==String(PublicKey.default),'Canonical public intent address required.');return value;}
function freeze(value){if(value&&typeof value==='object'){Object.values(value).forEach(freeze);Object.freeze(value);}return value;}
const bindingNames=['generationId','generationIdentityDigest','genesisHash','programId','programDataSha256','authority','runtimeReleaseDigest'];
function eventSequence(event,mint){
 const match=new RegExp('^agency:'+mint+':0:(0|[1-9]\\d{0,9})$').exec(event.id),sequence=match?Number(match[1]):NaN;assert(Number.isSafeInteger(sequence)&&sequence>=0&&sequence<=0xffffffff,'Canonical public promotion sequence required.');return sequence;
}
// Parsing a copied DTO proves only its bounded internal consistency. A caller
// still needs its fixed trusted transport and independent owner/source pins.
export function parsePromotionPublicIntentData(value){
 const p=fields(value,['schemaVersion','kind','intentId','binding','mint','sourceHash','eventHash','event','financialAdmission','postingAllowed']);
 assert(p.schemaVersion===1&&p.kind==='paid-promotion-public-intent'&&p.financialAdmission===false&&p.postingAllowed===false,'Public intent data cannot grant financial or posting authority.');
 const binding=publicData(fields(p.binding,bindingNames));assert(typeof binding.generationId==='string'&&/^[A-Za-z0-9_-]{1,128}$/.test(binding.generationId)&&binding.genesisHash===SOLANA_GENESIS.devnet&&['generationIdentityDigest','programDataSha256','runtimeReleaseDigest'].every(k=>hex(binding[k])),'Captured public intent generation binding differs.');canonicalKey(binding.programId);canonicalKey(binding.authority);
 const mint=canonicalKey(p.mint);assert(hex(p.intentId)&&hex(p.sourceHash)&&hex(p.eventHash),'Canonical public intent digests required.');
 const eventFields=fields(p.event,['id','kind','cluster','occurredAt','text'],['id','kind','cluster','occurredAt','text','proofs','payout']),event=publicData(p.event);assert(eventFields.kind==='agency_promotion'&&eventFields.cluster==='devnet'&&same(normalizeXPostEvent(event),event)&&allocationAuditHash(event)===p.eventHash,'Exact canonical public promotion event required.');
 const sequence=eventSequence(event,mint);assert(p.intentId===hash({kind,generationIdentityDigest:binding.generationIdentityDigest,mint,sequence}),'Exact public intent generation/event identity differs.');
 return freeze({schemaVersion:1,kind:'paid-promotion-public-intent',intentId:p.intentId,binding,mint,sourceHash:p.sourceHash,eventHash:p.eventHash,event,financialAdmission:false,postingAllowed:false});
}
function projection(recovered,intentId){
 const allowedRecovery=['status','intentId','intent','post','delivery','financialAdmission','signingAllowed','transportAllowed'],{status}=fields(recovered,['status'],allowedRecovery);assert(status==='original-only','A retained original public promotion intent is required.');
 const {intent}=fields(recovered,['intent'],allowedRecovery),allowedIntent=['version','kind','preparationId','binding','mint','sourceHash','promotionReceiptHash','sequence','amountLamports','promotionRecipient','agencyRevision','agencyFingerprint','fundingProofHash','fundingBefore','providerConfigHash','event','eventHash','createdAt'],p=fields(intent,['preparationId','binding','mint','sourceHash','eventHash','event'],allowedIntent);
 // Pick only public binding fields before traversing values. A private keeper
 // reference is deliberately absent from the exact seven-field public DTO.
 assert(p.preparationId===intentId,'Retained public intent identity differs.');const binding=fields(p.binding,bindingNames,[...bindingNames,'keeper']),result=parsePromotionPublicIntentData({schemaVersion:1,kind:'paid-promotion-public-intent',intentId,binding,mint:p.mint,sourceHash:p.sourceHash,eventHash:p.eventHash,event:p.event,financialAdmission:false,postingAllowed:false});
 const privateSequence=Object.getOwnPropertyDescriptor(intent,'sequence'),privateKind=Object.getOwnPropertyDescriptor(intent,'kind'),version=Object.getOwnPropertyDescriptor(intent,'version');assert((!privateSequence||privateSequence.value===eventSequence(result.event,result.mint))&&(!privateKind||privateKind.value===kind)&&(!version||version.value===1),'Exact retained public intent event identity differs.');return result;
}
export async function readPromotionPublicIntent(options){
 const {custodyResident,intentId}=fields(options,['custodyResident','intentId']),actual=requireDevnetGenerationCustodyResident(custodyResident),refs=Object.fromEntries(['store','generation','policy','appStore','rewardStore'].map(k=>[k,actual[k]]));
 assert(hex(intentId),'Exact retained public intent ID required.');
 const check=()=>{const current=requireDevnetGenerationCustodyResident(custodyResident);assert(current===actual&&Object.entries(refs).every(([k,v])=>current[k]===v),'Actual private public-intent resident ownership changed.');};
 check();const producer=createCustodyPromotionBillingSource({custodyResident});
 try{check();const recovered=await producer.recover({intentId});check();const result=projection(recovered,intentId);check();return result;}
 finally{try{producer.stop();}finally{await producer.drain();check();}}
}
