import test from 'node:test';
import assert from 'node:assert/strict';
import {creatorClaimRows} from '../server/creator-claim-rows.mjs';
import {creatorClaimGroups,summarizeCreatorFees,claimAllCreatorFees} from '../src/features/fees/creator-claim-all.js';
import {xClaimGroups,claimAllXRewards} from '../src/features/rewards/x-claim-all.js';
import {claimAllGroups,claimAllMessage,lamportsToSol} from '../src/features/shared/claim-all-loop.js';

const creator='Creator1111111111111111111111111111111111111';
function creatorState(){
  const launch=mint=>({mint,creatorWallet:creator,onchainVerified:true,cluster:'devnet',symbol:mint,pumpFeeRoute:{scope:'per-mint-v3'}});
  const settled=(mint,wallet)=>({mint,status:'finalized',allocationPlan:{status:'allocated-not-funded',creatorDirected:{walletLamports:String(wallet)}}});
  const collected=mint=>({mint,status:'collected',onchainVerified:true});
  return {
    launches:{AAA:launch('AAA'),BBB:launch('BBB'),CCC:{...launch('CCC'),creatorWallet:'someone-else'}},
    v3Settlements:{s1:settled('AAA',100),s2:settled('AAA',50),s3:settled('BBB',7),s4:settled('CCC',999),s5:settled('BBB',0)},
    collections:{s1:collected('AAA'),s2:collected('AAA'),s3:collected('BBB'),s4:collected('CCC'),s5:collected('BBB')},
    v3CreatorWalletPayout:{s2:{status:'finalized',balanceDeltaVerified:true,signature:'paid-sig'}},
  };
}

test('creator fees are listed per collection across every coin of the creator', () => {
  const rows=creatorClaimRows(creatorState(),creator);
  assert.deepEqual(rows.map(row=>[row.id,row.mint,row.amountLamports,row.status]),
    [['s1','AAA','100','claimable'],['s2','AAA','50','paid'],['s3','BBB','7','claimable']]);
  const summary=summarizeCreatorFees(rows,{AAA:{symbol:'AAA'}});
  assert.deepEqual(summary.total,{earned:157n,paid:50n,claimable:107n,pending:0n});
  assert.deepEqual(creatorClaimGroups(rows).map(group=>[group.mint,group.amountLamports,group.items.length]),[['AAA',100n,1],['BBB',7n,1]]);
});

test('claim all creator fees pays each coin, batching coins with several collections', async () => {
  let rows=[{mint:'AAA',collectionSignature:'s1',amountLamports:'100',status:'claimable'},
    {mint:'AAA',collectionSignature:'s2',amountLamports:'50',status:'claimable'},
    {mint:'BBB',collectionSignature:'s3',amountLamports:'7',status:'claimable'}];
  const paths=[];
  const request=async path=>{
    paths.push(path);
    const mint=path.split('/')[3];
    rows=rows.map(row=>row.mint===mint?{...row,status:'paid'}:row);
    if(path.endsWith('v3-creator-wallet-claim-batch'))
      return {data:{status:'finalized',mint,wallet:'W',collections:['s1','s2'],amountLamports:'150',signature:'x'}};
    return {data:{status:'finalized',mint,collectionSignature:'s3',recipient:'W',amount:'7',signature:'y',balanceDeltaVerified:true}};
  };
  const result=await claimAllCreatorFees({session:{address:'W'},load:async()=>rows,request,ensureSession:async()=>true,assertCurrent:()=>{}});
  assert.equal(result.paidLamports,157n);
  assert.equal(result.paidCoins,2);
  assert.deepEqual(paths,['/api/tokens/AAA/v3-creator-wallet-claim-batch','/api/tokens/BBB/v3-creator-wallet-payout/s3']);
});

test('claim all X rewards pays every coin with ready rewards and skips paid ones', async () => {
  let claims=[{scope:'per-mint-v3',mint:'AAA',amountLamports:'30',canPrepare:true},{scope:'per-mint-v3',mint:'AAA',amountLamports:'20',canPrepare:true},
    {scope:'per-mint-v3',mint:'BBB',amountLamports:'9',receiptVerified:true},{scope:'per-mint-v3',mint:'CCC',amountLamports:'5',canPrepare:false}];
  assert.deepEqual(xClaimGroups(claims).map(group=>[group.mint,group.amountLamports]),[['AAA',50n]]);
  const request=async path=>{
    claims=claims.map(claim=>claim.mint==='AAA'?{...claim,receiptVerified:true}:claim);
    return {data:{status:'paid',mint:'AAA',wallet:'W',collections:['a','b'],amountLamports:'50',
      payment:{signature:'p',finalized:true,balanceDeltaVerified:true,amount:'50'}}};
  };
  const result=await claimAllXRewards({session:{address:'W'},load:async()=>claims,request,ensureSession:async()=>true,assertCurrent:()=>{}});
  assert.equal(result.paidLamports,50n);
  assert.equal(result.paidCoins,1);
});

test('the shared loop keeps going after a failure and reports it', async () => {
  const groups=[{key:'a',mint:'a',amountLamports:5n},{key:'b',mint:'b',amountLamports:6n}];
  const result=await claimAllGroups({load:async()=>groups.filter(group=>!group.done),
    claimGroup:async group=>{if(group.key==='a')throw new Error('Vault busy');group.done=true;return 'paid';}});
  assert.equal(result.paidLamports,6n);
  assert.equal(result.failures[0].error,'Vault busy');
  assert.equal(claimAllMessage(result,lamportsToSol,'X rewards'),'0.000000006 SOL paid from 1 coin. 1 could not be paid now: Vault busy');
  assert.equal(lamportsToSol(1_500_000_000n),'1.5');
});

test('claiming one coin pays only that coin, across all of its levels', async () => {
  const {claimAllReferralRewards}=await import('../src/features/referrals/claim-all.js');
  let claims=[{mint:'AAA',level:1,amountLamports:'10',status:'claimable',collectionSignature:'a1'},
    {mint:'AAA',level:2,amountLamports:'4',status:'claimable',collectionSignature:'a2'},
    {mint:'BBB',level:1,amountLamports:'99',status:'claimable',collectionSignature:'b1'}];
  const paid=[];
  const request=async path=>{
    const [,,,mint,,,level]=path.split('/');
    const claim=claims.find(item=>item.mint===mint&&item.level===Number(level));
    paid.push(`${mint}:${level}`);
    claims=claims.map(item=>item===claim?{...item,status:'paid'}:item);
    return {data:{status:'finalized',recipient:'W',mint,collectionSignature:claim.collectionSignature,level:claim.level,amount:claim.amountLamports,signature:'s',balanceDeltaVerified:true}};
  };
  const result=await claimAllReferralRewards({session:{address:'W'},mint:'AAA',load:async()=>claims,request,ensureSession:async()=>true,assertCurrent:()=>{}});
  assert.deepEqual(paid.sort(),['AAA:1','AAA:2']);
  assert.equal(result.paidLamports,14n);
  assert.equal(claims.find(item=>item.mint==='BBB').status,'claimable');
  let creatorRows=[{mint:'AAA',collectionSignature:'s1',amountLamports:'5',status:'claimable'},{mint:'BBB',collectionSignature:'s2',amountLamports:'6',status:'claimable'}];
  const creatorPaths=[];
  const one=await claimAllCreatorFees({session:{address:'W'},mint:'BBB',load:async()=>creatorRows,ensureSession:async()=>true,assertCurrent:()=>{},
    request:async path=>{creatorPaths.push(path);creatorRows=creatorRows.map(row=>row.mint==='BBB'?{...row,status:'paid'}:row);
      return {data:{status:'finalized',mint:'BBB',collectionSignature:'s2',recipient:'W',amount:'6',signature:'y',balanceDeltaVerified:true}};}});
  assert.deepEqual(creatorPaths,['/api/tokens/BBB/v3-creator-wallet-payout/s2']);
  assert.equal(one.paidLamports,6n);
});
