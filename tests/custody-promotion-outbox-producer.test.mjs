// Logical privileged owner/client/source/commit shims only. The public intent
// parser and canonical hashes are real; this is not PG/HTTP/posting acceptance.
import test from 'node:test';
import assert from 'node:assert/strict';
import {registerHooks} from 'node:module';
import {Keypair} from '@solana/web3.js';
import {devnetGenerationDigest as hash,devnetGenerationDigests} from '../server/devnet-generation-policy.mjs';
import {allocationAuditHash} from '../server/allocation-audit-hash.mjs';
const key=n=>String(Keypair.fromSeed(new Uint8Array(32).fill(n)).publicKey),hex='a'.repeat(64);
const actual=await import('../server/custody-promotion-outbox-producer.mjs').catch(e=>{if(e.code==='ERR_MODULE_NOT_FOUND')return{};throw e;});
async function logical(t,{flag='true',missingGetter=false,missingClient=false,withKeeper=false}={}){
 const store={},generation={},policy={version:3,generation:{generationId:'outbox-logical',cluster:'devnet',genesisHash:'EtWTRABZaYq6iMfeYKouRu166VU2xqa1wcaWoxPkrZBG',deployment:{programId:key(1),programDataSha256:hex,authority:key(2),...(withKeeper?{keeper:key(9)}:{})}},runtimeRelease:{serial:1,build:'b'.repeat(40)}},
  env={FUNDED_DEVNET_PROMOTION_LAUNCH_ENABLED:'true',...(flag===null?{}:{FUNDED_DEVNET_PROMOTION_OUTBOX_ENABLED:flag})},context={store,policy,env},owned={store,policy,context},digests=devnetGenerationDigests(policy),
  binding={generationId:policy.generation.generationId,generationIdentityDigest:digests.generationIdentityDigest,genesisHash:policy.generation.genesisHash,...Object.fromEntries(['programId','programDataSha256','authority'].map(k=>[k,policy.generation.deployment[k]])),runtimeReleaseDigest:digests.runtimeReleaseDigest},mint=key(3),event={id:'agency:'+mint+':0:0',kind:'agency_promotion',cluster:'devnet',occurredAt:'2026-12-15T00:00:00.000Z',text:'Synthetic agency promotion for editorial review.'},
  intentId=hash({kind:'agency-promotion-billing-intent-v1',generationIdentityDigest:binding.generationIdentityDigest,mint,sequence:0}),dto={schemaVersion:1,kind:'paid-promotion-public-intent',intentId,binding,mint,sourceHash:'c'.repeat(64),eventHash:allocationAuditHash(event),event,financialAdmission:false,postingAllowed:false};
 const state={store,generation,policy,context,owned,dto,valid:true,identity:{},repository:{},client:{},source:{},sourceScope:{generation,source:{kind:'protected-v3-launch',mint},sourceHash:dto.sourceHash,generationIdentityDigest:binding.generationIdentityDigest},receipts:new WeakMap(),getter:0,clientCreates:0,inspects:0,sourceReads:0,inserts:0,clientStops:0,clientDrains:0,sharedStops:0,lastCap:null,fault:null,inserted:true,missingClient};
 const controlURL='data:text/javascript,'+encodeURIComponent('export const state={};')+'#'+crypto.randomUUID(),{state:s}=await import(controlURL);Object.assign(s,state);
 const shim=body=>'data:text/javascript,'+encodeURIComponent(`import assert from 'node:assert/strict';import{state as s}from ${JSON.stringify(controlURL)};${body}`),
  url=new URL('../server/custody-promotion-outbox-producer.mjs?logical='+crypto.randomUUID(),import.meta.url).href,
  replacements=new Map([
   ['./devnet-generation-admission.mjs',shim("export function requireDevnetGenerationAdmission(g){assert(s.valid&&g===s.generation,'Actual logical generation required');return s.owned;}export function requireDevnetGenerationSourceIdentity(v){assert(v===s.source,'Actual logical source identity required');return s.sourceScope;}")],
   ['./postgres-store.mjs',shim("export function requirePostgresStoreIdentity(v){assert(v===s.store,'Actual logical SQL owner required');return s.identity;}export function requirePostgresStoreIsolation(v){assert(v===s.store);return{component:s.component||'app',policy:s.policy};}"+(missingGetter?'':"export function requireOwnedPromotionOutboxRepository(v){assert(v===s.store);s.getter++;return s.repository;}"))],
   ['./custody-resident-client.mjs',shim("export function createCustodyResidentClient(p){assert(p.store===s.store&&p.generation===s.generation);s.clientCreates++;return s.client;}export function requireOwnedCustodyResidentClient(v,p){assert(v===s.client&&p.store===s.store&&p.generation===s.generation,'Actual logical client owner required');return v;}")],
   ['./postgres/promotion-outbox.mjs',shim("export function requirePromotionOutboxCommit(v,r){assert(r===s.repository&&s.receipts.has(v),'Actual logical repository COMMIT required');return structuredClone(s.receipts.get(v));}")],
   ['./devnet-generation-policy.mjs',shim(`export {devnetGenerationDigests} from ${JSON.stringify(new URL('../server/devnet-generation-policy.mjs',import.meta.url).href)};export function validateDevnetGenerationCustodyAPISelection(){return s.selected!==false;}`)],
  ]),hook=registerHooks({resolve(specifier,parent,next){const r=parent.parentURL===url&&replacements.get(specifier);return r?{url:r,shortCircuit:true}:next(specifier,parent);}});
 let api;try{api=await import(url).catch(e=>{if(e.code==='ERR_MODULE_NOT_FOUND')return{};throw e;});}finally{hook.deregister();}
 assert.equal(typeof api.createPromotionOutboxProducer,'function');assert.equal(typeof api.requirePromotionOutboxInsertion,'function');
 generation.assertStoreBindings=()=>{assert(s.valid&&s.owned.store===store);};generation.publicDescriptor=()=>({generationIdentityDigest:binding.generationIdentityDigest});
 generation.assertReleaseCurrent=async()=>{if(s.fault)await s.fault('release');assert(s.valid);};generation.inspectSource=async request=>{s.sourceReads++;assert.deepEqual(request,{source:{kind:'protected-v3-launch',mint:s.dto.mint}});if(s.fault)await s.fault('source');return s.source;};
 if(!missingClient)s.client.inspectPromotionIntent=async input=>{s.inspects++;assert.deepEqual(input,{intentId});if(s.fault)await s.fault('intent');return structuredClone(s.dto);};
 s.client.stop=()=>{s.clientStops++;};s.client.drain=async()=>{s.clientDrains++;};s.repository.stop=()=>{s.sharedStops++;};
 s.repository.insert=async cap=>{s.inserts++;s.lastCap=cap;const material=api.requirePromotionOutboxInsertion(cap,{repository:s.repository});assert.deepEqual(material,{accountId:'fundedvip',event:s.dto.event,eventHash:s.dto.eventHash});if(s.fault)await s.fault('insert');api.requirePromotionOutboxInsertion(cap,{repository:s.repository});const receipt={},facts={row:{accountId:'fundedvip',eventId:s.dto.event.id,event:s.dto.event,createdAt:'2026-12-15T00:00:00.000123Z'},databaseNow:1797292800000,inserted:s.inserted,financialAdmission:false};s.lastReceipt=receipt;s.receipts.set(receipt,structuredClone(facts));if(s.fault)await s.fault('receipt');return{row:facts.row,receipt};};
 let producer;const create=()=>{producer=api.createPromotionOutboxProducer({store,generation});return producer;};t.after(async()=>{producer?.stop();await producer?.drain();});return{api,state:s,create,intentId,binding};
}

test('promotion outbox actual guards refuse copied owners and insertion capabilities before caller getters',()=>{
 assert.equal(typeof actual.createPromotionOutboxProducer,'function');let reads=0;const generation={};Object.defineProperty(generation,'policy',{get(){reads++;throw Error('owner getter');}});
 assert.throws(()=>actual.createPromotionOutboxProducer({store:{},generation}),/actual|private|generation/i);const pins={};Object.defineProperty(pins,'repository',{enumerable:true,get(){reads++;throw Error('pins getter');}});
 assert.throws(()=>actual.requirePromotionOutboxInsertion({},pins),/actual|private|scope/i);assert.equal(reads,0);
});
test('logical promotion outbox absent or literal false selection is dormant before optional repositories clients and intent reads',async t=>{
 for(const flag of [null,'false']){const f=await logical(t,{flag}),p=f.create();assert.equal(p.enabled,false);await assert.rejects(p.enqueue({intentId:f.intentId}),/disabled|dormant/i);assert.equal(f.state.getter,0);assert.equal(f.state.clientCreates,0);assert.equal(f.state.inspects,0);}
 for(const flag of ['TRUE',true,'1']){const f=await logical(t,{flag});assert.throws(f.create,/literal|selection/i);assert.equal(f.state.getter,0);}
});
test('logical promotion outbox binds actual source and seven intent pins and consumes an owned commit without posting authority',async t=>{
 const f=await logical(t),p=f.create();assert.equal(p.enabled,true);const result=await p.enqueue({intentId:f.intentId});
 assert.deepEqual(result,{intentId:f.intentId,eventId:f.state.dto.event.id,inserted:true,retained:true,postingAllowed:false,financialAdmission:false});assert.equal(f.state.inspects,1);assert.equal(f.state.sourceReads,1);assert.equal(f.state.inserts,1);
 assert.throws(()=>f.api.requirePromotionOutboxInsertion(f.state.lastCap,{repository:f.state.repository}),/actual|scope|revoked/i);
});
test('logical promotion outbox replays the retained exact event and never stops shared store or repository',async t=>{
 const f=await logical(t),p=f.create(),first=await p.enqueue({intentId:f.intentId});f.state.inserted=false;const again=await p.enqueue({intentId:f.intentId});assert.equal(first.eventId,again.eventId);assert.equal(again.inserted,false);
 p.stop();await p.drain();assert.equal(f.state.clientStops,1);assert(f.state.clientDrains>=1);assert.equal(f.state.sharedStops,0);
});
test('logical promotion outbox binds the seven public fields while the actual generation deployment also retains its keeper',async t=>{
 const f=await logical(t,{withKeeper:true}),p=f.create();assert.equal(Object.keys(f.binding).length,7);assert.equal(Object.hasOwn(f.binding,'keeper'),false);
 assert.equal((await p.enqueue({intentId:f.intentId})).retained,true);
});
test('logical promotion outbox refuses missing future getter or readonly client method before dispatch',async t=>{
 const a=await logical(t,{missingGetter:true});assert.throws(a.create,/repository|hook|getter/i);assert.equal(a.state.clientCreates,0);
 const b=await logical(t,{missingClient:true});assert.throws(b.create,/intent|method|client/i);assert.equal(b.state.inspects,0);assert.equal(b.state.clientStops,1);
});
test('logical promotion outbox refuses caller extras intent getters and mismatched intent source or binding without insertion',async t=>{
 for(const fault of ['extra','getter','intent','generation','release','mint-source','source-hash','source-owner','event','payout']){const f=await logical(t),p=f.create();let input={intentId:f.intentId},reads=0;
  if(fault==='extra')input.repo={};if(fault==='getter')Object.defineProperty(input,'intentId',{enumerable:true,get(){reads++;throw Error('intent getter');}});
  if(fault==='intent')f.state.dto.intentId='f'.repeat(64);if(fault==='generation')f.state.dto.binding.generationIdentityDigest='f'.repeat(64);if(fault==='release')f.state.dto.binding.runtimeReleaseDigest='f'.repeat(64);
  if(fault==='mint-source')f.state.sourceScope.source.mint=key(4);if(fault==='source-hash')f.state.sourceScope.sourceHash='f'.repeat(64);if(fault==='source-owner')f.state.sourceScope.generation={};if(fault==='event')f.state.dto.event.text='Changed';
  if(fault==='payout'){f.state.dto.event.payout={kind:'holder',amountLamports:'1',recipient:key(5)};f.state.dto.eventHash=allocationAuditHash(f.state.dto.event);}
  await assert.rejects(p.enqueue(input),undefined,fault);assert.equal(reads,0);assert.equal(f.state.inserts,0);
 }
});
test('logical promotion outbox rechecks flags owner repository and source identity after slow awaits',async t=>{
 for(const fault of ['flag','paid-flag','owner','repository','source']){const f=await logical(t),p=f.create();f.state.fault=async stage=>{if(stage==='source'){
  if(fault==='flag')f.state.context.env.FUNDED_DEVNET_PROMOTION_OUTBOX_ENABLED='false';if(fault==='paid-flag')f.state.context.env.FUNDED_DEVNET_PROMOTION_LAUNCH_ENABLED='false';if(fault==='owner')f.state.valid=false;if(fault==='repository')f.state.repository={};if(fault==='source')f.state.sourceScope.sourceHash='f'.repeat(64);
 }};await assert.rejects(p.enqueue({intentId:f.intentId}));assert.equal(f.state.inserts,0);}
});
test('logical promotion outbox revokes active insertion capabilities on stop and drains only owned client operations',async t=>{
 const f=await logical(t),p=f.create();let entered,release;const held=new Promise(resolve=>{release=resolve;}),ready=new Promise(resolve=>{entered=resolve;});
 f.state.fault=async stage=>{if(stage==='insert'){entered();await held;}};const pending=p.enqueue({intentId:f.intentId});void pending.catch(()=>{});await ready;p.stop();
 assert.throws(()=>f.api.requirePromotionOutboxInsertion(f.state.lastCap,{repository:f.state.repository}),/actual|scope|stopped/i);release();await assert.rejects(pending);await p.drain();assert.equal(f.state.sharedStops,0);assert.equal(f.state.clientStops,1);
});
test('logical promotion outbox validates actual committed row and revokes capabilities after finalizer failure',async t=>{
 for(const fault of ['receipt','account','event','identity']){const f=await logical(t),p=f.create();f.state.fault=async stage=>{if(stage==='receipt'){
  if(fault==='receipt')f.state.receipts=new WeakMap();else if(fault==='identity')f.state.identity={};else{const facts=f.state.receipts.get(f.state.lastReceipt);if(fault==='account')facts.row.accountId='other';else facts.row.event.text='Changed committed content';}
 }};await assert.rejects(p.enqueue({intentId:f.intentId}));assert.throws(()=>f.api.requirePromotionOutboxInsertion(f.state.lastCap,{repository:f.state.repository}),/actual|scope|revoked/i);}
});
