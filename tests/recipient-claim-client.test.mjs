import test from 'node:test';
import assert from 'node:assert/strict';
import {claimCreatorFees} from '../src/features/fees/claim-creator-fees.js';
import {claimReferralReward} from '../src/features/referrals/claim-reward.js';
for(const type of ['creator','referral'])for(const status of ['verification-pending','finalized'])test(`${type} claim preserves ${status} response and signature`,async()=>{
 const proof={status,signature:'same-saved-signature',mint:'mint',collectionSignature:'source',level:3,recipient:'wallet',amount:'4908',...(status==='finalized'?{balanceDeltaVerified:true}:{})};
 const common={session:{address:'wallet'},ensureSession:async()=>true,assertCurrent:()=>{},request:async()=>({status:status==='finalized'?200:202,data:proof})};
 const result=type==='creator'?await claimCreatorFees({...common,mint:'mint',collectionSignature:'source',amountLamports:'4908'}):await claimReferralReward({...common,claim:{mint:'mint',collectionSignature:'source',level:3,amountLamports:'4908'}});
 assert.equal(result.status,status);assert.equal(result.signature,proof.signature);assert.equal(result.balanceDeltaVerified,status==='finalized'?true:undefined);
});
