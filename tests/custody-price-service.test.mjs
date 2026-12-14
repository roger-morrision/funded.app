import test from 'node:test';
import assert from 'node:assert/strict';
const api=await import('../server/custody-price-service.mjs').catch(error=>{if(error.code==='ERR_MODULE_NOT_FOUND')return{};throw error;});
test('independent price service refuses caller owners keys callbacks and accessor dependencies before secret access',async()=>{
 assert.equal(typeof api.createCustodyPriceService,'function','Fixed independent price service required.');let reads=0;for(const extra of ['keypair','readKey','fetch','connection','pool','token','review']){const options={resident:{}};Object.defineProperty(options,extra,{enumerable:true,get(){reads++;throw Error('PRIVATE DEPENDENCY READ');}});await assert.rejects(api.createCustodyPriceService(options),/exact|actual|private|opaque/i);}const options={};Object.defineProperty(options,'resident',{enumerable:true,get(){reads++;throw Error('OWNER READ');}});await assert.rejects(api.createCustodyPriceService(options),/exact|actual|private|opaque/i);assert.equal(reads,0);await assert.rejects(api.createCustodyPriceService({resident:{publicDescriptor:()=>({component:'price-resident'})}}),/actual|private|opaque/i);
});
