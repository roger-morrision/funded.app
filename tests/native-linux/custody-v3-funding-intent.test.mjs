import test from 'node:test';
import assert from 'node:assert/strict';
import {prepareCustodyV3FundingIntent,requireCustodyV3FundingIntent} from '../../server/custody-v3-funding-intent.mjs';
import {custodyV3FundingFixture} from '../helpers/custody-v3-funding-fixture.mjs';
test('actual generation native collections and signed settlement derive exact V3 community and holder intents without signing authority',async t=>{
 const f=await custodyV3FundingFixture(t),saved=new Map();
 for(const kind of ['community','holder-reward']){
  const result=await prepareCustodyV3FundingIntent({...f.options,kind}),descriptor=requireCustodyV3FundingIntent(result.intent,{store:f.store,generation:f.generation});
  assert.equal(descriptor.allocation.amount,kind==='community'?f.allocationPlan.protocol.communityLamports:f.allocationPlan.creatorDirected.holderLamports);assert.equal(descriptor.financialAdmission,false);assert.equal(descriptor.collection.signature,f.collected.signature);assert.equal(descriptor.settlement.signature,f.settled.signature);assert.equal(descriptor.allocation.category,kind==='community'?5:0);
  assert.throws(()=>requireCustodyV3FundingIntent({...result.intent}));assert.deepEqual((await prepareCustodyV3FundingIntent({...f.options,kind})).descriptor,descriptor);saved.set(kind,descriptor);
 }
 await f.advancePolicy();for(const[kind,descriptor]of saved)assert.deepEqual((await prepareCustodyV3FundingIntent({...f.options,kind})).descriptor,descriptor,'Later native policy growth cannot create another funding identity.');
 const next=await f.nextRelease();for(const[kind,descriptor]of saved)assert.deepEqual((await prepareCustodyV3FundingIntent({...f.options,store:next.store,generation:next.generation,kind})).descriptor,descriptor,'Compatible releases retain the original economic identity.');
});
test('actual V3 native funding intent refuses copied ownership changed native signatures allocations and concurrent source mutations',async t=>{
 const f=await custodyV3FundingFixture(t),saved=structuredClone((await f.store.read()).v3Settlements[f.collected.signature]);
 await assert.rejects(prepareCustodyV3FundingIntent({...f.options,store:{read:()=>f.store.read(),update:work=>f.store.update(work)}}));
 await f.store.update(state=>{state.v3Settlements[f.collected.signature].allocationPlan.protocol.communityLamports='1';});await assert.rejects(prepareCustodyV3FundingIntent(f.options),/allocation differs/);await f.store.update(state=>{state.v3Settlements[f.collected.signature]=structuredClone(saved);});
 const original=f.settled.transaction.transaction.signatures[0];f.settled.transaction.transaction.signatures[0]=f.collected.signature;await assert.rejects(prepareCustodyV3FundingIntent(f.options),/signature/);f.settled.transaction.transaction.signatures[0]=original;
 const statuses=f.connection.getSignatureStatuses;f.connection.getSignatureStatuses=async signatures=>{const result=await statuses(signatures);signatures.forEach((signature,index)=>{if(signature===f.collected.signature)result.value[index].confirmationStatus='confirmed';});return result;};await assert.rejects(prepareCustodyV3FundingIntent(f.options),/finalized/);f.connection.getSignatureStatuses=statuses;
 await f.store.update(state=>{state.v3CreatorRewardFunding||={};state.v3CreatorRewardFunding[f.collected.signature]={amount:f.allocationPlan.creatorDirected.holderLamports};});await assert.rejects(prepareCustodyV3FundingIntent({...f.options,kind:'holder-reward'}),/combined funding/);await f.store.update(state=>{delete state.v3CreatorRewardFunding[f.collected.signature];});
 const read=f.connection.getAccountInfo;let changed=false;f.connection.getAccountInfo=async(...args)=>{if(!changed){changed=true;await f.store.update(state=>{state.v3Settlements[f.collected.signature].allocationPlan.protocol.communityLamports='1';});}return read(...args);};await assert.rejects(prepareCustodyV3FundingIntent(f.options),/source changed|allocation differs/);
});
