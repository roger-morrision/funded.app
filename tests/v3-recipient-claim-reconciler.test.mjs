import test from 'node:test';
import assert from 'node:assert/strict';
import {pendingRecipientClaims,reconcileRecipientClaims} from '../server/v3-recipient-claim-reconciler.mjs';

const now=Date.parse('2026-12-18T06:30:00Z'),at=ms=>new Date(now-ms).toISOString();
const state={
  launches:{M:{onchainVerified:true,pumpFeeRoute:{scope:'per-mint-v3'}}},
  v3Settlements:{C1:{status:'finalized',mint:'M'},C2:{status:'finalized',mint:'M'}},
  v3CreatorWalletPayout:{
    C1:{status:'verification-pending',signature:'S1',collectionSignature:'C1',mint:'M',recipient:'W',startedAt:at(60_000)},
    C2:{status:'verification-pending',signature:'S2',collectionSignature:'C2',mint:'M',recipient:'W',startedAt:at(2_000)},
  },
  v3ReferralPayouts:{
    'C1:2':{status:'verification-pending',signature:'S3',collectionSignature:'C1',mint:'M',recipient:'R',level:2,startedAt:at(30_000)},
    'C1:9':{status:'verification-pending',signature:'S4',collectionSignature:'C1',mint:'M',recipient:'R',level:9,startedAt:at(30_000)},
    'C2:1':{status:'finalized',signature:'S5',collectionSignature:'C2',mint:'M',recipient:'R',level:1,startedAt:at(30_000)},
  },
};

test('only settled-age pending creator and referral payouts with a saved signature are picked',()=>{
  const picked=pendingRecipientClaims(state,{now});
  assert.deepEqual(picked.map(item=>[item.ledger,item.key,item.level]),[['v3CreatorWalletPayout','C1',null],['v3ReferralPayouts','C1:2',2]]);
});

test('each pending payout runs the replay recovery as its own recipient, read-only',async()=>{
  const calls=[],logs=[];
  const done=await reconcileRecipientClaims({store:{read:async()=>state},connection:{tag:'rpc'},programId:'P',authority:{publicKey:'A'},now,
    logger:{log:line=>logs.push(JSON.parse(line)),error:()=>{}},
    recover:async args=>{
      calls.push(args);
      assert.equal(args.recipientClaim,true);
      assert.equal(await args.claimRead(({connection})=>connection.tag),'rpc');
      assert.equal(await args.retryState(),null,'never authorizes a resend');
      return args.kind==='creator-wallet'?{status:200,data:{}}:{status:202,data:{}};
    }});
  assert.deepEqual(calls.map(c=>[c.kind,c.level,c.claimSession.wallet,c.ledger]),[['creator-wallet',null,'W','v3CreatorWalletPayout'],['referral',2,'R','v3ReferralPayouts']]);
  assert.deepEqual(done,['S1']);
  assert.equal(logs[0].event,'recipient_claim_reconciled');
});

test('a recovery error is logged and the other payouts still run',async()=>{
  let n=0;const errors=[];
  const done=await reconcileRecipientClaims({store:{read:async()=>state},connection:{},programId:'P',authority:{publicKey:'A'},now,
    logger:{log:()=>{},error:line=>errors.push(line)},recover:async()=>{if(n++===0)throw new Error('rpc down');return{status:200};}});
  assert.equal(errors.length,1);assert.deepEqual(done,['S3']);
});
