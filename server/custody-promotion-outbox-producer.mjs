// App-only queue insertion of an already retained private intent. This does not
// review, claim, post, bill, sign, send, or expose any financial admission.
import assert from 'node:assert/strict';
import {isDeepStrictEqual as same} from 'node:util';
import * as factory from './postgres-store.mjs';
import {requireDevnetGenerationAdmission,requireDevnetGenerationSourceIdentity} from './devnet-generation-admission.mjs';
import {devnetGenerationDigests,validateDevnetGenerationCustodyAPISelection} from './devnet-generation-policy.mjs';
import {createCustodyResidentClient,requireOwnedCustodyResidentClient} from './custody-resident-client.mjs';
import {requirePromotionOutboxCommit} from './postgres/promotion-outbox.mjs';
import {allocationAuditHash} from './allocation-audit-hash.mjs';
import {SOLANA_GENESIS} from '../solana-network.js';
import {trackProcessOperation} from './process-lifecycle.mjs';
const insertions=new WeakMap(),hex=value=>typeof value==='string'&&/^[a-f0-9]{64}$/.test(value);
function exact(value,names){
 assert(value&&Object.getPrototypeOf(value)===Object.prototype,'Exact promotion outbox producer input required.');const d=Object.getOwnPropertyDescriptors(value);
 assert(Reflect.ownKeys(d).length===names.length&&names.every(k=>d[k]?.enumerable&&Object.hasOwn(d[k],'value')),'Exact promotion outbox producer fields required.');return Object.fromEntries(names.map(k=>[k,d[k].value]));
}
function deploymentFields(value){return Object.fromEntries(['programId','programDataSha256','authority'].map(name=>{const d=Object.getOwnPropertyDescriptor(value,name);assert(d?.enumerable&&Object.hasOwn(d,'value'),'Own public promotion deployment field required.');return[name,d.value];}));}
function flag(env,name){const d=Object.getOwnPropertyDescriptor(env,name);assert(!d||d.enumerable&&Object.hasOwn(d,'value'),'Own literal promotion outbox selection required.');assert(!d||['true','false'].includes(d.value),'Literal promotion outbox selection required.');return d?.value==='true';}
function freeze(v){if(v&&typeof v==='object'){Object.values(v).forEach(freeze);Object.freeze(v);}return v;}
export function requirePromotionOutboxInsertion(scope,pins){
 // A copied/serialized scope cannot cause even a caller pins getter to run.
 const saved=insertions.get(scope);assert(saved,'Actual private promotion outbox insertion scope required.');
 const p=exact(pins,['repository']);assert(p.repository===saved.repository,'Promotion outbox insertion repository differs.');saved.check();return freeze(structuredClone(saved.material));
}
export function createPromotionOutboxProducer(options){
 const {store,generation}=exact(options,['store','generation']),actual=requireDevnetGenerationAdmission(generation),{context,policy}=actual;
 assert(actual.store===store&&context.store===store&&context.policy===policy&&!context.custodyBootstrap&&!context.priceBootstrap&&!context.residentBootstrap,'Actual app-only promotion outbox owner required.');
 const identity=factory.requirePostgresStoreIdentity(store),isolation=factory.requirePostgresStoreIsolation(store),env=context.env;
 assert(isolation.component==='app'&&isolation.policy===policy,'Actual isolated app promotion outbox owner required.');generation.assertStoreBindings({store});
 // Dormancy precedes the optional repository, fixed client, DTO module and
 // every credential/private transport dependency. Bootstrap may predate this.
 const enabled=flag(env,'FUNDED_DEVNET_PROMOTION_OUTBOX_ENABLED');let stopped=false;
 if(!enabled)return Object.freeze({enabled:false,enqueue:async()=>{throw Error('Promotion outbox disabled/dormant.');},stop(){stopped=true;},async drain(){}});
 const digests=devnetGenerationDigests(policy),g=policy.generation,expected=freeze({generationId:g.generationId,generationIdentityDigest:digests.generationIdentityDigest,genesisHash:g.genesisHash,...deploymentFields(g.deployment),runtimeReleaseDigest:digests.runtimeReleaseDigest});
 const base=()=>{
  assert(!stopped,'Promotion outbox producer stopped.');assert(requireDevnetGenerationAdmission(generation)===actual&&actual.context===context&&actual.store===store&&actual.policy===policy&&context.store===store&&context.policy===policy&&context.env===env,'Promotion outbox actual owner changed.');
  assert(!context.custodyBootstrap&&!context.priceBootstrap&&!context.residentBootstrap&&factory.requirePostgresStoreIdentity(store)===identity,'Promotion outbox SQL owner changed.');
  const current=factory.requirePostgresStoreIsolation(store);assert(current.component==='app'&&current.policy===policy,'Promotion outbox app isolation changed.');generation.assertStoreBindings({store});
  assert(policy.version===3&&g.cluster==='devnet'&&g.genesisHash===SOLANA_GENESIS.devnet&&policy.generation===g&&same(devnetGenerationDigests(policy),digests)
   &&flag(env,'FUNDED_DEVNET_PROMOTION_OUTBOX_ENABLED')&&flag(env,'FUNDED_DEVNET_PROMOTION_LAUNCH_ENABLED')&&validateDevnetGenerationCustodyAPISelection(env),'Current selected Devnet paid promotion outbox flags/binding required.');
 };base();
 assert(typeof factory.requireOwnedPromotionOutboxRepository==='function','Actual owned promotion outbox repository hook unavailable.');const repository=factory.requireOwnedPromotionOutboxRepository(store);
 assert(repository&&typeof repository.insert==='function','Actual owned promotion outbox repository required.');let client,inspect;
 try{client=createCustodyResidentClient({store,generation});requireOwnedCustodyResidentClient(client,{store,generation});inspect=client.inspectPromotionIntent;assert(typeof inspect==='function','Fixed readonly promotion intent client method unavailable.');}catch(error){client?.stop();throw error;}
 const active=new Set(),scopes=new Set(),check=()=>{base();assert(factory.requireOwnedPromotionOutboxRepository(store)===repository,'Promotion outbox repository changed.');requireOwnedCustodyResidentClient(client,{store,generation});assert(client.inspectPromotionIntent===inspect,'Readonly promotion intent client method changed.');};
 const after=async work=>{check();const result=await work();check();return result;};
 const current=()=>after(()=>generation.assertReleaseCurrent());
 async function enqueue(value){
  const {intentId}=exact(value,['intentId']);assert(hex(intentId),'Exact retained promotion intent ID required.');check();await current();
  const {parsePromotionPublicIntentData}=await after(()=>import('./custody-promotion-intent-public.mjs'));
  const dto=parsePromotionPublicIntentData(await after(()=>inspect.call(client,{intentId})));
  assert(dto.intentId===intentId&&same(dto.binding,expected)&&!Object.hasOwn(dto.event,'payout'),'Retained promotion intent requested identity/binding/event differs.');
  await current();const source=await after(()=>generation.inspectSource({source:{kind:'protected-v3-launch',mint:dto.mint}})),sourceIdentity=requireDevnetGenerationSourceIdentity(source);
  const sourceCheck=()=>{check();const scope=requireDevnetGenerationSourceIdentity(source);assert(scope===sourceIdentity&&scope.generation===generation&&scope.generationIdentityDigest===expected.generationIdentityDigest
    &&same(scope.source,{kind:'protected-v3-launch',mint:dto.mint})&&scope.sourceHash===dto.sourceHash,'Actual protected promotion source scope differs.');};sourceCheck();await current();sourceCheck();
  const material=freeze({accountId:'fundedvip',event:structuredClone(dto.event),eventHash:dto.eventHash}),scope=Object.freeze({});
  assert(material.event.kind==='agency_promotion'&&material.event.cluster==='devnet'&&allocationAuditHash(material.event)===material.eventHash,'Exact captured paid promotion event required.');
  insertions.set(scope,{repository,check:sourceCheck,material});scopes.add(scope);
  try{
   const saved=await after(()=>repository.insert(scope));sourceCheck();await current();sourceCheck();
   const facts=exact(requirePromotionOutboxCommit(saved.receipt,repository),['row','databaseNow','inserted','financialAdmission']),row=exact(facts.row,['accountId','eventId','event','createdAt']);
   assert(row.accountId==='fundedvip'&&row.eventId===dto.event.id&&same(row.event,dto.event)&&allocationAuditHash(row.event)===dto.eventHash&&typeof row.createdAt==='string'
    &&Number.isSafeInteger(facts.databaseNow)&&facts.databaseNow>0&&typeof facts.inserted==='boolean'&&facts.financialAdmission===false,'Actual promotion outbox committed event differs.');sourceCheck();
   return Object.freeze({intentId,eventId:row.eventId,inserted:facts.inserted,retained:true,postingAllowed:false,financialAdmission:false});
  }finally{insertions.delete(scope);scopes.delete(scope);}
 }
 return Object.freeze({enabled:true,enqueue:value=>{const operation=trackProcessOperation('promotion-outbox-producer',()=>enqueue(value));active.add(operation);void operation.then(()=>active.delete(operation),()=>active.delete(operation));return operation;},
  stop(){if(stopped)return;stopped=true;for(const scope of scopes)insertions.delete(scope);scopes.clear();client.stop();},async drain(){while(active.size)await Promise.allSettled([...active]);await client.drain();}});
}
