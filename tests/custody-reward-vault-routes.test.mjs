import test from 'node:test';
import assert from 'node:assert/strict';
import * as referral from '../server/referral-auth.mjs';

test('referral auth owner check rejects copied auth and wrong stores without invoking methods',()=>{
 assert.equal(typeof referral.requireOwnedReferralAuth,'function');
 let touched=0;const store={authRead(){touched++;}};
 const auth=referral.createReferralAuth(store);
 assert.equal(referral.requireOwnedReferralAuth(auth,{store,walletReferralClient:null}),auth);
 assert.throws(()=>referral.requireOwnedReferralAuth({...auth},{store,walletReferralClient:null}),/actual|owned/i);
 assert.throws(()=>referral.requireOwnedReferralAuth(auth,{store:{},walletReferralClient:null}),/store|owner/i);
 assert.throws(()=>referral.requireOwnedReferralAuth(auth,{store,walletReferralClient:{}}),/client|owner/i);
 const pins={};Object.defineProperty(pins,'store',{enumerable:true,get(){touched++;throw Error('Owner getter');}});pins.walletReferralClient=null;
 assert.throws(()=>referral.requireOwnedReferralAuth(auth,pins),/exact|data/i);
 assert.equal(Object.isFrozen(auth),true);assert.throws(()=>{auth.session=()=>({wallet:'copied'});},TypeError);
 assert.equal(touched,0);
});

test('fixed route factory rejects caller callbacks and accessor owners before dependency reads',async()=>{
 const module=await import('../server/routes/custody-reward-vault.mjs');
 let touched=0;const options={};
 for(const name of ['store','generation','custodyClient','walletReferralClient','referralAuth','body','respond'])Object.defineProperty(options,name,{enumerable:true,get(){touched++;throw Error('Owner getter');}});
 assert.throws(()=>module.createCustodyRewardVaultRoutes(options),/exact|data/i);assert.equal(touched,0);
 const fake={store:{read(){touched++;}},generation:{},custodyClient:{prepare(){touched++;}},walletReferralClient:{},referralAuth:{session(){touched++;}},body(){touched++;},respond(){touched++;}};
 assert.throws(()=>module.createCustodyRewardVaultRoutes(fake),/actual|owned/i);assert.equal(touched,0);
 for(const extra of [{fetchImpl(){}},{authorize(){}},{source:{}},{env:{}}])assert.throws(()=>module.createCustodyRewardVaultRoutes({...fake,...extra}),/exact/i);
});
