import test from 'node:test';
import assert from 'node:assert/strict';
const module=await import('../server/custody-paired-wallet-preparation.mjs').catch(error=>{if(error.code==='ERR_MODULE_NOT_FOUND')return{};throw error;});

test('paired wallet preparation requires the actual primary owner before dependency access',()=>{
 assert.equal(typeof module.createCustodyPairedWalletPreparation,'function');
 let reads=0;const options={};Object.defineProperty(options,'custodyResident',{enumerable:true,get(){reads++;throw Error('Do not access caller owner getters.');}});
 assert.throws(()=>module.createCustodyPairedWalletPreparation(options),/exact|data|accessor/i);assert.equal(reads,0);
 for(const owner of [{},Object.freeze({financialAdmission:true}),{publicDescriptor:()=>({component:'custody-resident'})}])assert.throws(()=>module.createCustodyPairedWalletPreparation({custodyResident:owner}),/actual private/i);
 assert.throws(()=>module.requireCustodyPairedWalletMutation(()=>({row:{}})),/actual private/i);
});
