import test from 'node:test';
import assert from 'node:assert/strict';
const api=await import('../server/custody-launch-service-quote.mjs').catch(e=>{if(e.code==='ERR_MODULE_NOT_FOUND')return{};throw e;});
const sql=await import('../server/postgres/launch-service-quotes.mjs').catch(e=>{if(e.code==='ERR_MODULE_NOT_FOUND')return{};throw e;});
test('private launch quote rejects dependency injection and copied owners before getters',()=>{
 assert.equal(typeof api.createLaunchServiceQuoteProducer,'function');let reads=0;
 for(const name of ['store','connection','policy','env','quote','clock','amountLamports']){const options={custodyResident:{}};Object.defineProperty(options,name,{enumerable:true,get(){reads++;throw Error('caller getter');}});assert.throws(()=>api.createLaunchServiceQuoteProducer(options),/exact/i);}
 assert.throws(()=>api.createLaunchServiceQuoteProducer({custodyResident:{}}),/actual private isolated/i);assert.equal(reads,0);
});
test('launch quote JSON and caller SQL callbacks cannot acquire private provenance',()=>{
 assert.equal(typeof api.requireLaunchServiceQuoteMutation,'function');assert.equal(typeof sql.requireLaunchServiceQuoteCommit,'function');
 assert.throws(()=>api.requireLaunchServiceQuoteMutation(()=>({row:{paid:true}})),/actual private/i);
 for(const value of [{},{paid:true},{amountLamports:'20000000'}])assert.throws(()=>sql.requireLaunchServiceQuoteCommit(value,{}),/actual private/i);
});
