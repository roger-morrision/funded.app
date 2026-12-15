import test from 'node:test';
import assert from 'node:assert/strict';
const api=await import('../server/custody-launch-promotion-publication.mjs').catch(error=>{if(error.code==='ERR_MODULE_NOT_FOUND')return{};throw error;});
test('promotion publication refuses public paid terminal and reserve labels as private completion authority',async()=>{
 assert.equal(typeof api.publishPromotionLaunch,'function');assert.equal(typeof api.requirePromotionPublication,'function');
 for(const record of [{},{creatorLaunchBurn:{tier:'pro',receipt:{finalized:true}},promotionAgency:true,communityReserve:{verified:true}}]){
  assert.equal(api.hasPromotionPublication(record),false);assert.throws(()=>api.requirePromotionPublication(record,{},{}),/actual completed private promotion/i);
 }
 await assert.rejects(api.publishPromotionLaunch({store:{},generation:{},original:{paid:true},proof:{outcome:'succeeded'}}),/actual private/i);
});
test('promotion publication refuses caller dependencies before invoking accessors',async()=>{
 assert.equal(typeof api.publishPromotionLaunch,'function');let reads=0;
 const input={store:{},generation:{},original:{},proof:{}};
 Object.defineProperty(input,'verifyReserve',{enumerable:true,get(){reads++;throw Error('caller reserve');}});
 await assert.rejects(api.publishPromotionLaunch(input),/exact/i);assert.equal(reads,0);
});
