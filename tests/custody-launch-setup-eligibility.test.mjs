import test from 'node:test';
import assert from 'node:assert/strict';
const api=await import('../server/custody-launch-setup-eligibility.mjs').catch(e=>{if(e.code==='ERR_MODULE_NOT_FOUND')return{};throw e;});
const native=await import('../server/custody-native-launch-setup-adapter.mjs').catch(e=>{if(e.code==='ERR_MODULE_NOT_FOUND')return{};throw e;});
test('setup eligibility accepts only actual primary context and never caller receipts or callbacks',async()=>{
 assert.equal(typeof api.verifyRewardVaultSetupEligibility,'function');assert.equal(typeof api.requireRewardVaultSetupEligibility,'function');let reads=0;
 for(const name of ['quote','receipt','verify','paid','setupIdentity']){const options={context:{},mint:'mint',setupId:'a'.repeat(64)};Object.defineProperty(options,name,{enumerable:true,get(){reads++;throw Error('caller getter');}});await assert.rejects(api.verifyRewardVaultSetupEligibility(options),/exact/i);}
 await assert.rejects(api.verifyRewardVaultSetupEligibility({context:{},mint:'mint',setupId:'a'.repeat(64)}),/actual private/i);
 for(const value of [{},{paid:true},{financialAdmission:true}])assert.throws(()=>api.requireRewardVaultSetupEligibility(value,{context:{},mint:'mint',setupId:'a'.repeat(64)}),/actual private/i);assert.equal(reads,0);
});
test('fixed setup native adapter rejects generic context and extra dependencies before getters',async()=>{
 assert.equal(typeof native.verifyCustodyLaunchSetupQuote,'function');let reads=0;const options={context:{},request:{},wire:{}};Object.defineProperty(options,'verify',{enumerable:true,get(){reads++;throw Error('caller getter');}});await assert.rejects(native.verifyCustodyLaunchSetupQuote(options),/exact/i);
 await assert.rejects(native.verifyCustodyLaunchSetupQuote({context:{},request:{},wire:{}}),/actual private/i);assert.equal(reads,0);
});
