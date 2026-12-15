import test from 'node:test';
import assert from 'node:assert/strict';
import bs58 from 'bs58';
import {tradeReferralInput} from '../server/custody-trade-referrals.mjs';

test('Trade claim resume accepts only a saved signature and the existing quote and level',()=>{
 const claim={quoteId:'b14f364b-eaba-42ab-ac2b-148b88dae7d2',level:2};
 const resumeSignature=bs58.encode(new Uint8Array(64).fill(24));
 const resume={...claim,resumeSignature};
 assert.deepEqual(tradeReferralInput('claim',resume),resume);
 assert.deepEqual(tradeReferralInput('claim',claim),claim);
 for(const input of [
  {...resume,walletSignedTransaction:'new approval'},{...resume,amountRaw:'1'},{...resume,level:4},
  {...resume,resumeSignature:'0'},{...resume,resumeSignature:'1'.repeat(63)},{...resume,resumeSignature:'1'.repeat(89)},
  {...resume,resumeSignature:null},{...resume,resumeSignature:''},
 ])assert.throws(()=>tradeReferralInput('claim',input));
});
