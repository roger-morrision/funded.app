import test from 'node:test';
import assert from 'node:assert/strict';
import {summarizeReferralEarnings,claimAllReferralRewards,claimAllMessage} from '../src/features/referrals/claim-all.js';

const row=(mint,level,amount,status,n)=>({id:`${mint}${n}:${level}`,mint,level,amountLamports:String(amount),asset:'SOL',
  status,collectionSignature:`${mint}sig${n}`});

test('earnings are totalled overall, per level and per coin', () => {
  const summary=summarizeReferralEarnings([
    row('AAA',1,600,'paid',1),row('AAA',1,300,'claimable',2),row('AAA',2,100,'claimable',3),
    row('BBB',3,50,'verification-pending',1),row('BBB',3,999,'expired',2),
  ],{AAA:{symbol:'AAA',name:'Alpha'}});
  assert.deepEqual(summary.total,{earned:1050n,paid:600n,claimable:400n,pending:50n});
  assert.equal(summary.levels[1].earned,900n);
  assert.equal(summary.levels[2].claimable,100n);
  assert.equal(summary.levels[3].pending,50n);
  assert.deepEqual(summary.coins.map(coin=>[coin.label,coin.earned,coin.claimable]),[['$AAA',1000n,400n],['BBB…BBB',50n,0n]]);
  assert.equal(summary.coins[0].levels[1].paid,600n);
});

test('claim all pays coin by coin, batching several collections and retrying nothing that is pending', async () => {
  let claims=[row('AAA',1,300,'claimable',1),row('AAA',1,200,'claimable',2),row('BBB',2,40,'claimable',1),row('CCC',1,70,'claimable',1)];
  const calls=[];
  const request=async path=>{
    calls.push(path);
    if(path.includes('v3-referral-claim-batch')){
      claims=claims.map(item=>item.mint==='AAA'?{...item,status:'paid'}:item);
      return {data:{status:'finalized',mint:'AAA',level:1,collections:['a','b'],amountLamports:'500',signature:'s1'}};
    }
    if(path.includes('/BBB/')){
      const item=claims.find(entry=>entry.mint==='BBB');
      return {data:{status:'verification-pending',signature:'s2',recipient:'W',mint:'BBB',collectionSignature:item.collectionSignature,level:2,amount:'40'}};
    }
    throw new Error('RPC unavailable');
  };
  const result=await claimAllReferralRewards({session:{address:'W'},load:async()=>claims,request,
    ensureSession:async()=>true,assertCurrent:()=>{}});
  assert.equal(result.paidLamports,500n);
  assert.equal(result.paidCoins,1);
  assert.equal(result.pending,1);
  assert.equal(result.failures.length,1);
  assert.equal(calls.length,3);
  assert.match(calls[0],/\/api\/tokens\/AAA\/v3-referral-claim-batch\/1$/);
  assert.match(claimAllMessage(result,value=>value),/500 SOL paid from 1 coin\. 1 payout is still being verified/);
});

test('claim all with nothing unclaimed sends no transaction', async () => {
  const result=await claimAllReferralRewards({session:{address:'W'},load:async()=>[row('AAA',1,5,'paid',1)],
    request:async()=>{throw new Error('should not be called');},ensureSession:async()=>true,assertCurrent:()=>{}});
  assert.equal(result.paidLamports,0n);
  assert.equal(claimAllMessage(result,String),'No unclaimed referral rewards right now.');
});
