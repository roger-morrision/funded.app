import test from 'node:test';
import assert from 'node:assert/strict';
const api=await import('../server/custody-launch-creator-policy.mjs').catch(e=>{if(e.code==='ERR_MODULE_NOT_FOUND')return{};throw e;});
test('launch bootstrap policy exposes a proof prerequisite and refuses caller-created owners and proofs',()=>{
 assert.equal(typeof api.createCustodyLaunchCreatorPolicy,'function');
 assert.equal(typeof api.requireCustodyLaunchCreatorPolicy,'function');
 for(const custodyResident of [null,{},Object.freeze({financialAdmission:true})])assert.throws(()=>api.createCustodyLaunchCreatorPolicy({custodyResident}),/actual|custody|resident/i);
 assert.throws(()=>api.requireCustodyLaunchCreatorPolicy({},{}),/actual|proof/i);
 let reads=0;const input={};Object.defineProperty(input,'custodyResident',{enumerable:true,get(){reads++;throw Error('getter');}});
 assert.throws(()=>api.createCustodyLaunchCreatorPolicy(input),/data|exact|accessor/i);assert.equal(reads,0);
});
