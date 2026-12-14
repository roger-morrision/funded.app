import test from 'node:test';
import assert from 'node:assert/strict';
const price=await import('../server/custody-native-agency-price.mjs').catch(error=>{if(error.code==='ERR_MODULE_NOT_FOUND')return{};throw error;});
const adapter=await import('../server/custody-native-agency-adapter.mjs').catch(error=>{if(error.code==='ERR_MODULE_NOT_FOUND')return{};throw error;});
test('agency public price JSON labels and caller loaders cannot manufacture private allowlist provenance',async()=>{
 assert.equal(typeof price.requireCustodyAgencyPricePolicy,'function');for(const value of [null,{verified:true,allowOwnCoin:true,maxDailyLamports:'5000000000'},Object.freeze({rootOwned:true,readonly:true,policyHash:'a'.repeat(64)})])assert.throws(()=>price.requireCustodyAgencyPricePolicy(value),/actual|private|price/i);
 assert.equal(typeof price.loadCustodyAgencyPricePolicy,'function');let touched=0;await assert.rejects(price.loadCustodyAgencyPricePolicy({context:{generation:{verified:true}},get read(){touched++;throw Error('CALLER LOADER');}}));assert.equal(touched,0);
});
test('fixed agency quote preparation refuses copied generation and supplied market publisher or policy callbacks',async()=>{
 assert.equal(typeof adapter.prepareCustodyAgencyBuyback,'function');let reads=0;await assert.rejects(adapter.prepareCustodyAgencyBuyback({context:{generation:{verified:true}},mint:'label',agent:1,get readMarket(){reads++;throw Error('MARKET CALLBACK');}}));assert.equal(reads,0);
});
test('promotion JSON acknowledgements cannot authorize a native billing quote or publication',async()=>{
 assert.equal(typeof adapter.verifyCustodyAgencyQuote,'function');let reads=0;await assert.rejects(adapter.verifyCustodyAgencyQuote({context:{get generation(){reads++;throw Error('OWNER READ');}},request:{adapter:{kind:'agency-promotion-v1',input:{verified:true,status:'posted',postId:'123',deliveryHash:'a'.repeat(64)}}},wire:null}),/unsupported|provider/i);assert.equal(reads,0);
});
test('caller proxy labels cannot manufacture a private verified native terminal snapshot connection',async()=>{
 const {requireCustodyNativeTerminalConnection}=await import('../server/custody-native-proof.mjs');for(const context of [{connection:{}},{store:{},generation:{},connection:new Proxy({getTransaction:async()=>({verified:true})},{})},{nativeSnapshotVerified:true,connection:{}}])assert.throws(()=>requireCustodyNativeTerminalConnection(context),/actual private native terminal snapshot/i);
});
