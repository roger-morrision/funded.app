import test from 'node:test';
import assert from 'node:assert/strict';
import {createWalletReferralResident,requireWalletReferralResident} from '../server/wallet-referral-resident.mjs';
test('wallet referral producer refuses labels, cloned owners and caller store callbacks before reading them',()=>{
 let calls=0;
 const forged={assertCurrent(){calls++;},publicDescriptor(){calls++;return {financialAdmission:true};},store:{update(){calls++;}}};
 assert.throws(()=>createWalletReferralResident({custodyResident:forged}),/actual private isolated/i);
 assert.equal(calls,0);assert.throws(()=>requireWalletReferralResident(forged),/actual private wallet/i);
 const options={custodyResident:forged};Object.defineProperty(options,'store',{enumerable:true,get(){calls++;return forged.store;}});
 assert.throws(()=>createWalletReferralResident(options),/exact/i);assert.equal(calls,0);
});
