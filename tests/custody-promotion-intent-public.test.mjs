import test from 'node:test';
import assert from 'node:assert/strict';
import {registerHooks} from 'node:module';
import {Keypair} from '@solana/web3.js';
import {devnetGenerationDigest as hash} from '../server/devnet-generation-policy.mjs';
import {allocationAuditHash} from '../server/allocation-audit-hash.mjs';
import {SOLANA_GENESIS} from '../solana-network.js';
import {buildXPost} from '../server/x-post-content.mjs';
import {normalizeXPostEvent} from '../server/x-post-store.mjs';
const api=await import('../server/custody-promotion-intent-public.mjs').catch(e=>{if(e.code==='ERR_MODULE_NOT_FOUND')return{};throw e;});

test('public promotion intent export rejects copied owners and injected loaders before getters',async()=>{
 assert.equal(typeof api.readPromotionPublicIntent,'function');let reads=0;
 const v={custodyResident:{},intentId:'a'.repeat(64)};Object.defineProperty(v,'load',{enumerable:true,get(){reads++;throw Error('CALLER LOADER');}});
 await assert.rejects(api.readPromotionPublicIntent(v),/exact|fields/i);
 await assert.rejects(api.readPromotionPublicIntent({custodyResident:{},intentId:'a'.repeat(64)}),/actual|private|resident/i);assert.equal(reads,0);
});

async function logical(t){
 // Privileged loader substitutes the private owner and retained row reader.
 // These positives do not qualify real SQL, HTTP or source admission.
 const mint=String(Keypair.generate().publicKey),authority=String(Keypair.generate().publicKey),programId=String(Keypair.generate().publicKey),resident={},generation={},store={},binding={generationId:'public-intent',generationIdentityDigest:'a'.repeat(64),genesisHash:SOLANA_GENESIS.devnet,programId,programDataSha256:'b'.repeat(64),authority,runtimeReleaseDigest:'c'.repeat(64)},
  event={id:`agency:${mint}:0:0`,kind:'agency_promotion',cluster:'devnet',occurredAt:'2026-12-15T12:00:00.000Z',text:'Captured public promotion'},intentId=hash({kind:'agency-promotion-billing-intent-v1',generationIdentityDigest:binding.generationIdentityDigest,mint,sequence:0}),
  state={valid:true,reads:0,stops:0,drains:0,factories:0,resident,generation,store,binding,owner:{store,generation},row:{preparationId:intentId,binding,mint,sourceHash:'d'.repeat(64),eventHash:allocationAuditHash(event),event,providerConfigHash:'e'.repeat(64),fundingBefore:{private:'must not project'},amountLamports:'100'}};
 const control='data:text/javascript,'+encodeURIComponent('export const s={};')+'#'+crypto.randomUUID();Object.assign((await import(control)).s,state);const s=(await import(control)).s;
 const shim='data:text/javascript,'+encodeURIComponent(`import assert from 'node:assert/strict';import{s}from ${JSON.stringify(control)};
 export function requireDevnetGenerationCustodyResident(v){assert(s.valid&&v===s.resident,'Actual private resident required');return s.owner;}
 export function createCustodyPromotionBillingSource({custodyResident}){assert(custodyResident===s.resident);s.factories++;return{async recover({intentId}){s.reads++;if(s.afterRead)await s.afterRead();if(s.recoverError)throw Error('logical recovery refused');return s.recovery|| (s.absent?{status:'absent'}:{status:'original-only',intent:s.row,post:{private:true},delivery:{private:true}});},stop(){s.stops++;if(s.stopError)throw Error('logical stop refused');},async drain(){s.drains++;if(s.afterDrain)await s.afterDrain();if(s.drainError)throw Error('logical drain refused');}};}`);
 const target=new URL('../server/custody-promotion-intent-public.mjs?logical='+crypto.randomUUID(),import.meta.url).href,hook=registerHooks({resolve(specifier,c,next){return c.parentURL===target&&['./devnet-generation-custody.mjs','./custody-promotion-billing-source.mjs'].includes(specifier)?{url:shim,shortCircuit:true}:next(specifier,c);}});t.after(()=>hook.deregister());return{s,api:await import(target),intentId};
}

test('logical public intent export projects only committed public data and never exposes a capability or private billing rows',async t=>{
 const f=await logical(t),p=await f.api.readPromotionPublicIntent({custodyResident:f.s.resident,intentId:f.intentId});
 assert.deepEqual(Object.keys(p).sort(),['binding','event','eventHash','financialAdmission','intentId','kind','mint','postingAllowed','schemaVersion','sourceHash'].sort());
 assert.equal(p.intentId,f.intentId);assert.equal(p.financialAdmission,false);assert.equal(p.postingAllowed,false);assert.equal(p.eventHash,allocationAuditHash(p.event));
 assert.equal(JSON.stringify(p).includes('private'),false);assert(Object.isFrozen(p)&&Object.isFrozen(p.event)&&Object.isFrozen(p.binding));assert.equal(f.s.reads,1);assert.equal(f.s.stops,1);assert.equal(f.s.drains,1);
});

test('logical public intent export refuses missing changed identity event hash or owner and drains its fixed reader',async t=>{
 for(const fault of ['absent','intent','source','hash','event','binding','owner']){
  const f=await logical(t);if(fault==='absent')f.s.absent=true;if(fault==='intent')f.s.row.preparationId='f'.repeat(64);if(fault==='source')f.s.row.sourceHash='invalid';if(fault==='hash')f.s.row.eventHash='f'.repeat(64);
  if(fault==='event')f.s.row.event.id=`agency:${f.s.row.mint}:0:1`;if(fault==='binding')f.s.row.binding.genesisHash='wrong';if(fault==='owner')f.s.valid=false;
  await assert.rejects(f.api.readPromotionPublicIntent({custodyResident:f.s.resident,intentId:f.intentId}));
  if(fault!=='owner'){assert.equal(f.s.stops,1);assert.equal(f.s.drains,1);}
 }
});

test('logical public intent export refuses resident ownership changes across recovery or drain and always closes its own reader',async t=>{
 for(const phase of ['recovery','drain'])for(const fault of ['revoked','replaced','store','generation']){
  const f=await logical(t),change=async()=>{if(fault==='revoked')f.s.valid=false;if(fault==='replaced')f.s.owner={...f.s.owner};if(fault==='store')f.s.owner.store={};if(fault==='generation')f.s.owner.generation={};};
  if(phase==='recovery')f.s.afterRead=change;else f.s.afterDrain=change;
  await assert.rejects(f.api.readPromotionPublicIntent({custodyResident:f.s.resident,intentId:f.intentId}));assert.equal(f.s.stops,1);assert.equal(f.s.drains,1);
 }
});

test('logical public intent export refuses accessors unknown fields and malformed event data without executing getters',async t=>{
 for(const fault of ['row','binding','event','extra','symbol','prototype']){
  const f=await logical(t);let reads=0;const getter={enumerable:true,get(){reads++;throw Error('PRIVATE GETTER');}};
  if(fault==='row')Object.defineProperty(f.s.row,'sourceHash',getter);if(fault==='binding')Object.defineProperty(f.s.row.binding,'programId',getter);if(fault==='event')Object.defineProperty(f.s.row.event,'text',getter);if(fault==='extra')Object.defineProperty(f.s.row.event,'unexpected',getter);if(fault==='symbol')f.s.row.event[Symbol('hidden')]='extra';if(fault==='prototype')Object.setPrototypeOf(f.s.row.event,{foreign:true});
  await assert.rejects(f.api.readPromotionPublicIntent({custodyResident:f.s.resident,intentId:f.intentId}));assert.equal(reads,0);assert.equal(f.s.stops,1);assert.equal(f.s.drains,1);
 }
});

test('logical public intent export omits keeper and all private fields while returning a detached deeply frozen canonical event',async t=>{
 const f=await logical(t);f.s.row.binding.keeper=String(Keypair.generate().publicKey);const p=await f.api.readPromotionPublicIntent({custodyResident:f.s.resident,intentId:f.intentId});
 assert.deepEqual(Object.keys(p.binding).sort(),['generationId','generationIdentityDigest','genesisHash','programId','programDataSha256','authority','runtimeReleaseDigest'].sort());
 assert.equal(Object.hasOwn(p,'amountLamports'),false);assert.equal(Object.hasOwn(p,'providerConfigHash'),false);assert.equal(Object.hasOwn(p,'fundingBefore'),false);assert.equal(Object.hasOwn(p,'post'),false);assert.equal(Object.hasOwn(p,'delivery'),false);assert.equal(p.kind,'paid-promotion-public-intent');assert.equal(p.schemaVersion,1);
 f.s.row.event.text='changed afterward';assert.equal(p.event.text,'Captured public promotion');assert.throws(()=>{p.event.text='caller replacement';});assert.equal(f.s.row.event.text,'changed afterward');
});

test('logical public intent export refuses noncanonical sequence identity overflow oversized text and unnormalized timestamps',async t=>{
 for(const suffix of ['00','-1','4294967296','1e0']){
  const f=await logical(t);f.s.row.event.id=`agency:${f.s.row.mint}:0:${suffix}`;f.s.row.eventHash=allocationAuditHash(f.s.row.event);
  await assert.rejects(f.api.readPromotionPublicIntent({custodyResident:f.s.resident,intentId:f.intentId}));assert.equal(f.s.stops,1);assert.equal(f.s.drains,1);
 }
 for(const fault of ['text','timestamp','mint']){const f=await logical(t);if(fault==='text')f.s.row.event.text='x'.repeat(281);if(fault==='timestamp')f.s.row.event.occurredAt='2026-12-15T12:00:00Z';if(fault==='mint')f.s.row.mint='invalid';f.s.row.eventHash=allocationAuditHash(f.s.row.event);await assert.rejects(f.api.readPromotionPublicIntent({custodyResident:f.s.resident,intentId:f.intentId}));}
});

test('logical public intent export propagates read or cleanup refusal and drains even if stop fails',async t=>{
 for(const fault of ['recoverError','stopError','drainError']){const f=await logical(t);f.s[fault]=true;await assert.rejects(f.api.readPromotionPublicIntent({custodyResident:f.s.resident,intentId:f.intentId}),/logical.*refused/i);assert.equal(f.s.stops,1);assert.equal(f.s.drains,1);}
});

test('logical public intent export preserves the actual fixed agency event and its nested finalized public proof projection',async t=>{
 const f=await logical(t),event=normalizeXPostEvent({...buildXPost('agency_promotion',{mint:f.s.row.mint,name:'Captured token',symbol:'CAP',agencyVersion:'marketing-agency-v1',agentId:'x-promotion',sequence:0,budgetLamports:'100',proofs:[{signature:'3'.repeat(87),slot:100,cluster:'devnet',commitment:'finalized',verified:true}]},{cluster:'devnet',publicOrigin:'https://funded.vip'}),id:f.s.row.event.id,occurredAt:f.s.row.event.occurredAt});
 f.s.row.event=event;f.s.row.eventHash=allocationAuditHash(event);f.s.row.version=1;f.s.row.kind='agency-promotion-billing-intent-v1';f.s.row.sequence=0;
 const p=await f.api.readPromotionPublicIntent({custodyResident:f.s.resident,intentId:f.intentId});assert.deepEqual(p.event,event);assert(Object.isFrozen(p.event.proofs));assert.equal(p.eventHash,allocationAuditHash(event));assert.equal(p.postingAllowed,false);assert.equal(JSON.stringify(p).includes('must not project'),false);
});

test('pure public intent parser returns detached frozen data with no owner repository or posting capability',async t=>{
 assert.equal(typeof api.parsePromotionPublicIntentData,'function');const f=await logical(t),original=await f.api.readPromotionPublicIntent({custodyResident:f.s.resident,intentId:f.intentId}),copy=structuredClone(original),reads=f.s.reads,parsed=api.parsePromotionPublicIntentData(copy);
 assert.deepEqual(parsed,original);assert.notEqual(parsed,copy);assert.notEqual(parsed.binding,copy.binding);assert(Object.isFrozen(parsed)&&Object.isFrozen(parsed.binding)&&Object.isFrozen(parsed.event));assert.equal(parsed.financialAdmission,false);assert.equal(parsed.postingAllowed,false);copy.event.text='changed';assert.equal(parsed.event.text,original.event.text);assert.equal(f.s.reads,reads);
});

test('pure public intent parser refuses getters symbols unknown fields and keeper without evaluating accessors',async t=>{
 assert.equal(typeof api.parsePromotionPublicIntentData,'function');const f=await logical(t),original=await f.api.readPromotionPublicIntent({custodyResident:f.s.resident,intentId:f.intentId});
 for(const fault of ['top','binding','event','extra','symbol','keeper']){const value=structuredClone(original);let reads=0;const getter={enumerable:true,get(){reads++;throw Error('PURE DTO GETTER');}};
  if(fault==='top')Object.defineProperty(value,'sourceHash',getter);if(fault==='binding')Object.defineProperty(value.binding,'programId',getter);if(fault==='event')Object.defineProperty(value.event,'text',getter);if(fault==='extra')Object.defineProperty(value,'fetch',getter);if(fault==='symbol')value[Symbol('extra')]='hidden';if(fault==='keeper')value.binding.keeper=value.binding.authority;
  assert.throws(()=>api.parsePromotionPublicIntentData(value));assert.equal(reads,0);
 }
});

test('pure public intent parser refuses changed generation event or identity and any financial or posting grant',async t=>{
 assert.equal(typeof api.parsePromotionPublicIntentData,'function');const f=await logical(t),original=await f.api.readPromotionPublicIntent({custodyResident:f.s.resident,intentId:f.intentId});
 for(const fault of ['generation','genesis','mint','id','hash','version','kind','financial','posting','false-string']){const value=structuredClone(original);
  if(fault==='generation')value.binding.generationIdentityDigest='f'.repeat(64);if(fault==='genesis')value.binding.genesisHash='foreign';if(fault==='mint')value.mint=String(Keypair.generate().publicKey);if(fault==='id')value.intentId='f'.repeat(64);if(fault==='hash')value.eventHash='f'.repeat(64);if(fault==='version')value.schemaVersion=2;if(fault==='kind')value.kind='grant';if(fault==='financial')value.financialAdmission=true;if(fault==='posting')value.postingAllowed=true;if(fault==='false-string')value.postingAllowed='false';
  assert.throws(()=>api.parsePromotionPublicIntentData(value));
 }
});

test('pure internally consistent foreign generation intent remains data requiring an independent trusted caller binding',async t=>{
 assert.equal(typeof api.parsePromotionPublicIntentData,'function');const f=await logical(t),data=structuredClone(await f.api.readPromotionPublicIntent({custodyResident:f.s.resident,intentId:f.intentId}));data.binding.generationId='foreign-valid-generation';data.binding.generationIdentityDigest='f'.repeat(64);data.intentId=hash({kind:'agency-promotion-billing-intent-v1',generationIdentityDigest:data.binding.generationIdentityDigest,mint:data.mint,sequence:0});
 const parsed=api.parsePromotionPublicIntentData(data);assert.equal(parsed.binding.generationId,'foreign-valid-generation');assert.equal(parsed.financialAdmission,false);assert.equal(parsed.postingAllowed,false);assert.equal(Object.values(parsed).some(value=>typeof value==='function'),false);
});
