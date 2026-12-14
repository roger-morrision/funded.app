import test from 'node:test';
import assert from 'node:assert/strict';
const api=await import('../server/devnet-generation-launch-setup.mjs').catch(error=>{if(error.code==='ERR_MODULE_NOT_FOUND')return{};throw error;});

test('launch setup producer rejects caller stores native callbacks and copied owners before getters',()=>{
 assert.equal(typeof api.createLaunchSetupProducer,'function');let reads=0;
 for(const name of ['store','connection','verify','policy','env']){
  const options={custodyResident:{}};Object.defineProperty(options,name,{enumerable:true,get(){reads++;throw Error('Caller launch setup dependency read');}});
  assert.throws(()=>api.createLaunchSetupProducer(options),/exact/i);
 }
 assert.throws(()=>api.createLaunchSetupProducer({custodyResident:{get store(){reads++;throw Error('Copied launch setup writer');}}}),/actual private isolated/i);
 assert.equal(reads,0);
});

test('launch setup JSON labels and caller transitions never become private setup or SQL receipts',()=>{
 assert.equal(typeof api.requireLaunchSetupIdentity,'function');assert.equal(typeof api.requireLaunchSetupMutation,'function');
 for(const value of [null,{},Object.freeze({verified:true,kind:'reward-vault',financialAdmission:true}),{setupId:'a'.repeat(64)}])
  assert.throws(()=>api.requireLaunchSetupIdentity(value,{store:{},generation:{},kind:'reward-vault',mint:'caller'}),/actual private/i);
 assert.throws(()=>api.requireLaunchSetupMutation(()=>({verified:true})),/actual private/i);
});
