import test from 'node:test';
import assert from 'node:assert/strict';
import {claimReferralReward} from '../src/features/referrals/claim-reward.js';
import {summarizeReferralEarnings,referralClaimGroups} from '../src/features/referrals/claim-all.js';
import {tradeReferralPairedCoins} from '../src/features/fees/trade-referrals-client.js';

const wallet='4'.repeat(44),mint='3'.repeat(44),signature='5'.repeat(87),session={address:wallet};
const row={source:'app-trade-fee',status:'resume-ready',quoteId:'saved-quote',level:2,mint,
 recipient:wallet,wallet,asset:'SOL',quoteMint:'So11111111111111111111111111111111111111112',quoteDecimals:9,
 amountRaw:'123',amountLamports:'123',signature,payoutSignature:signature};
const args={session,claim:row,ensureSession:async()=>true,assertCurrent(){}};

test('explicit trade claim resume relays only the saved signature and verifies the same original',async()=>{
 let requests=0;
 const request=async(path,options)=>{
  requests++;assert.equal(path,'/api/trade-referrals/claims/saved-quote/2');
  assert.deepEqual(options,{method:'POST',body:{resumeSignature:signature}});
  return {data:{...row,status:'finalized',balanceDeltaVerified:true}};
 };
 const result=await claimReferralReward({...args,resume:true,request});
 assert.equal(result.signature,signature);assert.equal(requests,1);
 await assert.rejects(claimReferralReward({...args,resume:true,request:async()=>({data:{...row,status:'finalized',balanceDeltaVerified:true,signature:'other'}})}));
});

test('resuming a saved claim rejects wrong owners, malformed signatures and unrequested resume before relay',async()=>{
 let requests=0;
 const request=async()=>{requests++;throw Error('Unexpected relay');};
 for(const claim of [{...row,recipient:'other'},{...row,status:'verification-pending'},
  {...row,signature:'bad'},{...row,payoutSignature:'other'},{...row,source:'legacy'}])
  await assert.rejects(claimReferralReward({...args,claim,resume:true,request}));
 await assert.rejects(claimReferralReward({...args,request}));
 assert.equal(requests,0);
});

test('resumable SOL and token reservations remain owed and are excluded from Claim All',()=>{
 assert.equal(summarizeReferralEarnings([row]).total.pending,123n);
 assert.deepEqual(referralClaimGroups([row]),[]);
 const token={...row,quoteMint:'8'.repeat(44),quoteDecimals:6,asset:'USDC'};
 assert.equal(tradeReferralPairedCoins({claims:[token]})[0].pending,123n);
});
