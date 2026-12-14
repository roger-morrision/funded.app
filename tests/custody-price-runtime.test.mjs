import test from 'node:test';
import assert from 'node:assert/strict';
const api=await import('../server/custody-price-runtime.mjs').catch(error=>{if(error.code==='ERR_MODULE_NOT_FOUND')return{};throw error;});
test('fixed independent price runtime refuses alternate owners constructors and environment getters before dependencies',async()=>{
 assert.equal(typeof api.initializeCustodyPriceRuntime,'function');let reads=0;for(const extra of ['resident','pool','connection','readKey','service','listen']){const options={env:{}};Object.defineProperty(options,extra,{enumerable:true,get(){reads++;throw Error('RUNTIME INJECTION');}});await assert.rejects(api.initializeCustodyPriceRuntime(options),/exact|data/i);}const options={};Object.defineProperty(options,'env',{enumerable:true,get(){reads++;throw Error('ENV READ');}});await assert.rejects(api.initializeCustodyPriceRuntime(options),/exact|data/i);assert.equal(reads,0);await assert.rejects(api.initializeCustodyPriceRuntime({env:{}}));
});
