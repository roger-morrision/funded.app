import test from 'node:test';
import assert from 'node:assert/strict';
import {mkdtemp,rm} from 'node:fs/promises';
import {tmpdir} from 'node:os';
import {join} from 'node:path';
import {createAutomaticRewardStore} from '../server/automatic-reward-store.mjs';
const api=await import('../server/devnet-generation-admission.mjs').catch(error=>{if(error.code==='ERR_MODULE_NOT_FOUND')return {};throw error;});
test('inactive admission preserves normal defaults but refuses either sticky store marker',async t=>{
 assert.equal(typeof api.initializeDevnetGeneration,'function');
 const dir=await mkdtemp(join(tmpdir(),'generation-inactive-'));t.after(()=>rm(dir,{recursive:true,force:true}));
 const rewardStore=createAutomaticRewardStore(join(dir,'rewards.json')),store={read:async()=>({})};
 assert.equal(await api.initializeDevnetGeneration({policy:null,env:{},store,rewardStore}),null);
 await assert.rejects(api.initializeDevnetGeneration({policy:null,env:{},store:{read:async()=>({devnetGenerations:{active:{generationId:'old'}}})},rewardStore}),/generation.*policy|marked/i);
 await rewardStore.transaction(state=>{state.devnetGeneration={generationId:'old'};});
 await assert.rejects(api.initializeDevnetGeneration({policy:null,env:{SOLANA_CLUSTER:'mainnet-beta'},store,rewardStore}),/generation.*policy|marked/i);
});
test('JSON proofs fake pools stores and public flags cannot manufacture a native admission',async()=>{
 assert.equal(typeof api.initializeDevnetGeneration,'function');
 for(const policy of [{validated:true,generation:{generationId:'fake'}},{},Object.freeze({nativeVerified:true})])await assert.rejects(api.initializeDevnetGeneration({policy,env:{FUNDED_DEVNET_GENERATION_NATIVE:'true'},store:{databaseUrl:'postgresql://fake',pool:{query:async()=>({rows:[]})}},rewardStore:{filePath:'/fake'}}),/loaded|owned|policy/i);
 for(const value of [{ready:true,requireSource:()=>({})},null])assert.throws(()=>api.requireDevnetGenerationAdmission(value),/admission/i);
});
test('selected policy cannot be downgraded to null or an omitted dependency before store access',async()=>{
 let reads=0;await assert.rejects(api.initializeDevnetGeneration({policy:null,env:{SOLANA_CLUSTER:'devnet',VITE_SOLANA_CLUSTER:'devnet',FUNDED_DEVNET_GENERATION_POLICY_FILE:'/run/funded-devnet-generation/policy.json',FUNDED_DEVNET_GENERATION_POLICY_SHA256:'a'.repeat(64)},store:{read:async()=>{reads++;return {};}}}),/policy|selected/);assert.equal(reads,0);
});
test('inactive wrappers have no authority and forged admission cannot bypass unsupported native adapters',async()=>{
 assert.equal(typeof api.assertGenerationLaunchSource,'function');
 assert.equal(await api.assertGenerationLaunchSource({generation:null,mint:'asset',operation:'payout'}),null);
 assert.equal(await api.assertGenerationTradeFeeSource({generation:null,quoteId:'quote',signature:'sig',operation:'referral-claim'}),null);
 await assert.rejects(api.assertGenerationLaunchSource({generation:{requireSource:()=>({allowed:true})},mint:'asset',operation:'payout'}),/admission/i);
});
test('actual FILE transactions cannot delete or alter a provisioned sticky generation marker',async t=>{
 const dir=await mkdtemp(join(tmpdir(),'generation-sticky-file-'));t.after(()=>rm(dir,{recursive:true,force:true}));const store=createAutomaticRewardStore(join(dir,'rewards.json'));
 await store.transaction(state=>{state.devnetGeneration={version:1,generationIdentityDigest:'a'.repeat(64)};});
 await assert.rejects(store.transaction(state=>{delete state.devnetGeneration;}),/generation/i);
 await assert.rejects(store.transaction(state=>{state.devnetGeneration.generationIdentityDigest='b'.repeat(64);}),/generation/i);
 assert.equal((await store.read()).devnetGeneration.generationIdentityDigest,'a'.repeat(64));
});
