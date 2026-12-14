import test from 'node:test';
import assert from 'node:assert/strict';
const api=await import('../server/custody-price-policy.mjs').catch(error=>{if(error.code==='ERR_MODULE_NOT_FOUND')return{};throw error;});
test('independent price policy requires actual opaque owner and never accepts JSON evidence or evaluator callbacks',async()=>{
 for(const name of ['verifyCustodyPricePolicy','requireCustodyPricePolicy','evaluateCustodyPricePolicy'])assert.equal(typeof api[name],'function','Fixed price policy module required.');
 assert.equal(await api.verifyCustodyPricePolicy({resident:{publicDescriptor:()=>({component:'price-resident'})},genesisHash:'devnet',authority:'label',reservationId:'a'.repeat(64)}),null);for(const evidence of [{},Object.freeze({policyChecked:true,role:'independent-price'}),{version:1,financialAdmission:false}]){assert.throws(()=>api.requireCustodyPricePolicy(evidence),/private|actual|opaque/i);assert.throws(()=>api.evaluateCustodyPricePolicy(evidence,{}),/private|actual|opaque/i);}
 let reads=0;const input={resident:{},genesisHash:'devnet',authority:'label',reservationId:'a'.repeat(64)};for(const name of ['verifyNative','fetch','policy','read','keypair'])Object.defineProperty(input,name,{enumerable:true,get(){reads++;throw Error('CALLBACK READ');}});assert.equal(await api.verifyCustodyPricePolicy(input),null);assert.equal(reads,0);const accessor={};Object.defineProperty(accessor,'resident',{enumerable:true,get(){reads++;throw Error('OWNER READ');}});assert.equal(await api.verifyCustodyPricePolicy(accessor),null);assert.equal(reads,0);
});
