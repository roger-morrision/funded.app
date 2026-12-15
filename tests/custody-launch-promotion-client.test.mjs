import test from 'node:test';
import assert from 'node:assert/strict';
const api=await import('../server/custody-launch-promotion-client.mjs').catch(error=>{if(error.code==='ERR_MODULE_NOT_FOUND')return{};throw error;});

test('promotion launch client rejects URL token fetch callback and accessor injection before owned dependencies',async()=>{
 assert.equal(typeof api.postPromotionLaunch,'function');
 const base={generation:{},store:{},action:'config',input:{},access:{}};
 for(const extra of [{url:'https://caller.invalid'},{token:'caller'},{fetch(){}},{fetchImpl(){}},{authorize(){}},{env:{}}])await assert.rejects(api.postPromotionLaunch({...base,...extra}),/exact|field/i);
 let reads=0;const input={...base};Object.defineProperty(input,'store',{enumerable:true,get(){reads++;throw Error('OWNER GETTER');}});
 await assert.rejects(api.postPromotionLaunch(input),/exact|data|field/i);assert.equal(reads,0);
 await assert.rejects(api.postPromotionLaunch(base),/actual|owned|generation/i);
});

test('promotion launch public input is exact bounded copied data and cannot select a private mode',()=>{
 assert.equal(typeof api.promotionLaunchInput,'function');
 assert.deepEqual(api.promotionLaunchInput('config',{}),{});
 for(const value of [{mode:'promotion'},{policy:{}},{signingAllowed:true}])assert.throws(()=>api.promotionLaunchInput('config',value),/exact|field/i);
 assert.throws(()=>api.promotionLaunchInput('metadata',{}),/action|operation/i);
 let reads=0;const input={};Object.defineProperty(input,'mint',{enumerable:true,get(){reads++;throw Error('INPUT GETTER');}});
 assert.throws(()=>api.promotionLaunchInput('inspect',input),/exact|data|field|accessor/i);assert.equal(reads,0);
});

test('promotion launch consent input requires its original wallet ID and only the detached creator signature',()=>{
 const value={mint:'So11111111111111111111111111111111111111112',preparationId:'c'.repeat(64),policySignature:'2'.repeat(88)};
 assert.deepEqual(api.promotionLaunchInput('consent',value),value);
 for(const bad of [{...value,preparationId:'12345678-1234-4123-8123-123456789abc'},{...value,consentId:'d'.repeat(64)},{...value,policySignature:'caller JSON'},
  {mint:value.mint,preparationId:value.preparationId}])assert.throws(()=>api.promotionLaunchInput('consent',bad));
});

test('paid setup input requires only the original mint and wallet ID and rejects every caller signature',()=>{
 const input={mint:'So11111111111111111111111111111111111111112',preparationId:'c'.repeat(64)};
 assert.deepEqual(api.promotionLaunchInput('setup',input),input);
 assert.throws(()=>api.promotionLaunchInput('setup',{...input,policySignature:'2'.repeat(88)}),/exact|field/i);
});
