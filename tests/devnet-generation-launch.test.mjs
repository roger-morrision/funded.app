import test from 'node:test';
import assert from 'node:assert/strict';
import * as api from '../server/devnet-generation-admission.mjs';
import {createLaunchRouterCosignRoute} from '../server/routes/launch-router-cosign.mjs';
import {createGenerationTradeQuoteProducer,requireGenerationTradeQuoteInsertion} from '../server/devnet-generation-trade-quote.mjs';
import {requireGenerationTradeSourceInsertion} from '../server/devnet-generation-trade-fee.mjs';
import {requireGenerationLaunchSourceInsertion} from '../server/devnet-generation-launch.mjs';
import {requireOwnedPostgresGenerationState} from '../server/postgres-store.mjs';

test('copied native source JSON and public readiness flags cannot manufacture a source identity or permit',()=>{
 assert.equal(typeof api.requireDevnetGenerationSourceIdentity,'function');
 assert.equal(typeof api.requireDevnetGenerationSourcePermit,'function');
 for(const value of [null,{native:true,verified:true,sourceMembership:true,slot:999999999,sourceHash:'a'.repeat(64)},Object.freeze({kind:'protected-v3-launch',mint:'old',financialAdmission:true})]){
  assert.throws(()=>api.requireDevnetGenerationSourceIdentity(value),error=>error.status===503);
  assert.throws(()=>api.requireDevnetGenerationSourcePermit(value),error=>error.status===503);
 }
});
test('physical generation validator refuses forged permit before any signer store or RPC capability',async()=>{
 assert.equal(typeof api.assertDevnetGenerationSourcePermit,'function');let touches=0;
 await assert.rejects(api.assertDevnetGenerationSourcePermit({permit:{nativeVerified:true},get generation(){touches++;throw Error('Untrusted getter touched');}}),error=>error.status===503);assert.equal(touches,0);
});
test('registration vault setup requires a distinct private capability and cannot grant funding authority',async()=>{
 assert.equal(typeof api.requireDevnetGenerationRegistrationSetupPermit,'function');assert.equal(typeof api.assertDevnetGenerationRegistrationSetupPermit,'function');
 const fake={creationSignature:'native-label',creationSlot:999999999,mint:'new-mint',registrationIntentHash:'a'.repeat(64),setupOnly:true};
 assert.throws(()=>api.requireDevnetGenerationRegistrationSetupPermit(fake),error=>error.status===503);assert.throws(()=>api.requireDevnetGenerationSourcePermit(fake),error=>error.status===503);
 let touched=0;await assert.rejects(api.assertDevnetGenerationRegistrationSetupPermit({permit:fake,get generation(){touched++;throw Error('No capability');}}),error=>error.status===503);assert.equal(touched,0);
});
test('copied launch preparation JSON is not an owned readonly preparation identity',()=>{
 assert.equal(typeof api.requireDevnetGenerationLaunchPreparationIdentity,'function');for(const value of [null,{generationId:'label-only',absence:{slot:999999999},mintIntentSignature:'signed:true'}])assert.throws(()=>api.requireDevnetGenerationLaunchPreparationIdentity(value),error=>error.status===503);
});
test('selected generation without an actual owner refuses launch co-signing before readiness and custody getters',async()=>{
 const names=['FUNDED_DEVNET_GENERATION_POLICY_FILE','FUNDED_DEVNET_GENERATION_POLICY_SHA256','SOLANA_CLUSTER','VITE_SOLANA_CLUSTER'],before=Object.fromEntries(names.map(name=>[name,process.env[name]]));let touched=0,result;
 try{Object.assign(process.env,{FUNDED_DEVNET_GENERATION_POLICY_FILE:'/run/funded-devnet-generation/policy.json',FUNDED_DEVNET_GENERATION_POLICY_SHA256:'a'.repeat(64),SOLANA_CLUSTER:'devnet',VITE_SOLANA_CLUSTER:'devnet'});
  const handle=createLaunchRouterCosignRoute({solanaCluster:'devnet',body:async()=>({mint:'label'}),v3LaunchConfig:()=>{touched++;throw Error('READINESS TOUCHED');},v3AuthorityKeypair:()=>{touched++;throw Error('SIGNER TOUCHED');},respond:(res,status,data)=>{result={status,data};}});
  assert.equal(await handle({method:'POST'}, {},new URL('http://local/api/launch-router-cosign')),true);assert.equal(result.status,503);assert.equal(touched,0);
 }finally{for(const name of names)if(before[name]===undefined)delete process.env[name];else process.env[name]=before[name];}
});
test('copied quote source and transaction labels cannot satisfy deny-only native insertion predicates',()=>{
 const row={nativeVerified:true,sourceHash:'a'.repeat(64),generationBinding:{generationIdentityDigest:'b'.repeat(64)}};
 for(const check of [requireGenerationTradeQuoteInsertion,requireGenerationTradeSourceInsertion,requireGenerationLaunchSourceInsertion])assert.throws(()=>check({state:{},key:'label',row,before:new Map()}),error=>error.status===503);
 assert.throws(()=>requireOwnedPostgresGenerationState({}, {databaseUrl:'copied-label',owned:true}),/owned/);
});
test('readonly original quote factory refuses a copied context before any caller store or signing getter',()=>{
 let touched=0;assert.throws(()=>createGenerationTradeQuoteProducer({context:{nativeVerified:true,get store(){touched++;throw Error('No caller store');}}}),/private.*context/);assert.equal(touched,0);
});
