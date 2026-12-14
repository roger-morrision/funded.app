import test from 'node:test';
import assert from 'node:assert/strict';

test('app custody composition requires exact actual owners before callback or option getters',async()=>{
 const {createAppCustodyRuntime}=await import('../server/app-custody-runtime.mjs');let reads=0;
 const fields=['store','generation','walletReferralClient','referralAuth','body','respond'],input={};
 for(const name of fields)Object.defineProperty(input,name,{enumerable:true,get(){reads++;throw Error('Composition getter');}});
 assert.throws(()=>createAppCustodyRuntime(input),/exact|data/i);assert.equal(reads,0);
 const fake={store:{read(){reads++;}},generation:{},walletReferralClient:{},referralAuth:{},body(){reads++;},respond(){reads++;}};
 assert.throws(()=>createAppCustodyRuntime(fake),/actual|owned|generation/i);
 for(const extra of [{enabled:true},{env:{}},{source:{}},{client:{}}])assert.throws(()=>createAppCustodyRuntime({...fake,...extra}),/exact/i);assert.equal(reads,0);
});
