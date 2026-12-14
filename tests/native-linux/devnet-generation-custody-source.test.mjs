// Actual primary PG/FILE ownership, private paid setup and synthetic native bank.
import test from 'node:test';
import assert from 'node:assert/strict';
import {custodyLaunchSetupFixture} from '../helpers/custody-launch-setup-fixture.mjs';
import {createCustodyReservationJournal} from '../../server/custody-reservation-journal.mjs';
import {verifyCustodyNativeQuote,requireCustodyNativeQuote,custodyHash} from '../../server/custody-native-costs.mjs';
import {assertDevnetGenerationSourcePermit} from '../../server/devnet-generation-admission.mjs';
import {requireDevnetGenerationResident} from '../../server/devnet-generation-resident.mjs';
import {execFileSync} from 'node:child_process';
import {readFile,writeFile} from 'node:fs/promises';

async function reservation(t){
 const f=await custodyLaunchSetupFixture(t),journal=createCustodyReservationJournal({store:f.store,generation:f.generation});t.after(async()=>{journal.stop();await journal.drain();});
 const quote=await verifyCustodyNativeQuote({store:f.store,generation:f.generation,request:f.request});assert(quote);
 const durable=requireCustodyNativeQuote(quote,{store:f.store});assert.deepEqual(JSON.parse(JSON.stringify(durable)),durable,'Native quote facts must survive the exact durable JSON round trip.');
 const saved=await journal.reserve({request:f.request,quote}),row=saved.row,request={source:{kind:'protected-v3-launch-setup',mint:f.request.sources[0].mint},operation:'custody-sign',family:'reward',intentId:f.request.intentId,intentHash:f.request.intentHash,phase:'vault',messageHash:row.messageHash,reservationId:row.reservationId,quoteHash:custodyHash(row.quote),signerPublicKey:f.request.authority};
 return{...f,journal,saved,scope:{genesisHash:f.request.genesisHash,authority:f.request.authority,reservationId:row.reservationId},sourceRequest:request};
}

test('actual primary paid setup issues one opaque authority-only source permit without granting other sources',async t=>{
 const f=await reservation(t),permit=await f.generation.requireSource(f.sourceRequest),pins={generation:f.generation,permit,...f.sourceRequest,store:f.store,rewardStore:f.rewardStore};
 assert.deepEqual(permit,{});assert.equal(JSON.stringify(permit),'{}');assert(Object.isFrozen(permit));
 await assertDevnetGenerationSourcePermit(pins);
 for(const value of [{...permit},structuredClone(permit),{financialAdmission:true}])await assert.rejects(assertDevnetGenerationSourcePermit({...pins,permit:value}),/permit|actual/i);
 for(const generation of [f.appGeneration,requireDevnetGenerationResident(f.resident).generation])assert.throws(()=>generation.requireSource(f.sourceRequest),{code:'DEVNET_GENERATION_ADAPTER_UNSUPPORTED'});
 for(const patch of [{source:{...f.sourceRequest.source,kind:'protected-v3-launch'}},{family:'paired'},{phase:'reserve'},{operation:'key-load'}])await assert.rejects(async()=>f.generation.requireSource({...f.sourceRequest,...patch}),/unsupported|fixed|exact/i);
 for(const method of ['requireRegistrationSetup','requireRouterInitialization','requireTradeFeeSource'])assert.throws(()=>f.generation[method]({}),{code:'DEVNET_GENERATION_ADAPTER_UNSUPPORTED'});
 assert.equal(f.generation.publicDescriptor().financialAdmission,false);assert.equal((await f.journal.readOriginal(f.scope)).revision,1);
});

test('source permit rejects altered immutable scope and accessors before native dependencies',async t=>{
 const f=await reservation(t),permit=await f.generation.requireSource(f.sourceRequest),pins={generation:f.generation,permit,...f.sourceRequest,store:f.store,rewardStore:f.rewardStore};
 for(const patch of [{quoteHash:'f'.repeat(64)},{messageHash:'f'.repeat(64)},{reservationId:'f'.repeat(64)},{signerPublicKey:f.policy.generation.deployment.keeper},{intentHash:'f'.repeat(64)},{intentId:'other'},{source:{...f.sourceRequest.source,mint:f.policy.generation.deployment.keeper}}])await assert.rejects(assertDevnetGenerationSourcePermit({...pins,...patch}),/differ|scope|request|signer/i);
 let reads=0;const accessor={...f.sourceRequest};Object.defineProperty(accessor,'source',{enumerable:true,get(){reads++;throw Error('must not read');}});await assert.rejects(async()=>f.generation.requireSource(accessor),/accessor|data|exact/i);assert.equal(reads,0);
 await assert.rejects(async()=>f.generation.requireSource({...f.sourceRequest,financialAdmission:true}),/exact|field/i);
 await assert.rejects(assertDevnetGenerationSourcePermit({...pins,store:f.appStore}),/store|owner|differ/i);
});

test('fresh lower costs retain original quote hash and fresh budget loss revokes the source permit',async t=>{
 const f=await reservation(t),permit=await f.generation.requireSource(f.sourceRequest),pins={generation:f.generation,permit,...f.sourceRequest,store:f.store,rewardStore:f.rewardStore};
 f.connection.getFeeForMessage=async()=>({context:{slot:f.clock.slot+1},value:4999});await assertDevnetGenerationSourcePermit(pins);
 f.connection.getBalanceAndContext=async()=>({context:{slot:f.clock.slot+1},value:3000005999});await assert.rejects(assertDevnetGenerationSourcePermit(pins),/floor|budget/i);
 assert.equal((await f.journal.readOriginal(f.scope)).revision,1);
});

test('current FILE marker, active epoch and readonly launch policy mount remain independent source requirements',async t=>{
 for(const mode of ['file','epoch','policy'])await t.test(mode,async sub=>{
  const f=await reservation(sub),permit=await f.generation.requireSource(f.sourceRequest),pins={generation:f.generation,permit,...f.sourceRequest,store:f.store,rewardStore:f.rewardStore};
  if(mode==='file'){const path=f.residentEnv.AUTOMATIC_REWARD_STORE_PATH,value=JSON.parse(await readFile(path,'utf8'));delete value.devnetGeneration;await writeFile(path,JSON.stringify(value));}
  if(mode==='epoch')await f.control.query("UPDATE funded_private.generation_registry SET payload=jsonb_set(payload,'{activeRuntimeReleaseDigest}',to_jsonb($1::text)) WHERE entity_key='active'",['f'.repeat(64)]);
  if(mode==='policy')execFileSync('mount',['-o','remount,bind,rw','/run/funded-devnet-generation']);
  await assert.rejects(assertDevnetGenerationSourcePermit(pins),/FILE|marker|epoch|release|active|readonly|mount/i);
  const row=(await f.control.query('SELECT payload FROM funded_private.custody_reservations WHERE reservation_id=$1',[f.scope.reservationId])).rows[0].payload;assert.equal(row.revision,1);assert.equal(row.original,undefined);
 });
});
