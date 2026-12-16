import test from 'node:test';
import assert from 'node:assert/strict';
import {claimAllCreatorFees} from '../src/features/fees/creator-claim-all.js';
import {claimAllReferralRewards,claimReferralsEverywhere} from '../src/features/referrals/claim-all.js';
import {createClaimTogether,walletPaying} from '../src/features/shared/wallet-claim.js';
import {lamportsToSol,sequenceClaimApprovals} from '../src/features/shared/claim-all-loop.js';
import {claimAllPaired} from '../src/features/shared/paired-claims.js';

const mint='3'.repeat(44),wallet='4'.repeat(44);
const signatures=['5'.repeat(87),'6'.repeat(87),'7'.repeat(87)];
const session={address:wallet};
const standard='standard-v3-claim';
const pending='verification-pending';
const sol='So11111111111111111111111111111111111111112';
const levels={creator:{claimAll:claimAllCreatorFees,path:'v3-creator-wallet-payout',batch:'v3-creator-wallet-claim-batch'},
 referral:{claimAll:claimAllReferralRewards,path:'v3-referral-payout',batch:'v3-referral-claim-batch/2',level:2}};

for(const [kind,{claimAll,path,batch,level}] of Object.entries(levels)){
 for(const stop of ['rejected','owner changed','paid']){
  test(`${kind} Claim All claims distinct Standard sources when the second is ${stop}`,async()=>{
   const claims=signatures.map((collectionSignature,index)=>({
    mint,collectionSignature,level,claimMode:standard,status:index===2?pending:'claimable',amountLamports:String(10000+index),
   }));
   const events=[];
   let current=true;
   const assertCurrent=()=>assert(current,'Wallet changed');
   const endpoint=source=>`/api/tokens/${mint}/${path}/${source}${level?'/2':''}`;
   // Leave every row visible during the click to exercise de-duplication on a stale read.
   const request=async(url,{method,body})=>{
    assertCurrent();
    assert.equal(method,'POST');
    assert(!url.includes('claim-batch'),'the selected server rejects a multi-source batch');
    const claim=claims.find(row=>url===endpoint(row.collectionSignature));
    assert.equal(claim?.status,'claimable','never submit a verifying original');
    const source=claim.collectionSignature;
    const proof={source:standard,mint,recipient:wallet,level,collectionSignature:source,amount:claim.amountLamports};
    events.push([source,body]);
    if(!Object.keys(body).length){
     if(stop==='owner changed'&&source===signatures[1])current=false;
     return {data:{...proof,status:'awaiting-wallet-signature',transaction:source}};
    }
    assert.deepEqual(body,{walletSignedTransaction:'approved-'+source});
    return {data:{...proof,status:'finalized',signature:'wallet-'+source,balanceDeltaVerified:true}};
   };
   const pay=walletPaying(request,async data=>{
    const source=data.collectionSignature;
    events.push([source,'wallet']);
    if(source===signatures[1]&&stop==='rejected')throw Error('Wallet approval rejected');
    return {walletSignedTransaction:'approved-'+source};
   });
   const outcome=await claimAll({session,load:async()=>claims,ensureSession:async()=>true,assertCurrent,request,
    requestStandard:(url,options)=>pay(url,{...options,assertWalletCurrent:assertCurrent})});
   assert.deepEqual(events,[
    [signatures[0],{}],[signatures[0],'wallet'],[signatures[0],{walletSignedTransaction:'approved-'+signatures[0]}],
    [signatures[1],{}],...(stop==='owner changed'?[]:[[signatures[1],'wallet']]),
    ...(stop==='paid'?[[signatures[1],{walletSignedTransaction:'approved-'+signatures[1]}]]:[]),
   ]);
   assert.equal(outcome.paidLamports,stop==='paid'?20001n:10000n);
   assert.equal(outcome.paidCoins,1);assert.equal(outcome.failures.length,stop==='paid'?0:1);
  });
 }
 test(`${kind} Claim All keeps the batch route for an unmarked mint`,async()=>{
  let rows=signatures.slice(0,2).map(collectionSignature=>({mint,collectionSignature,level,status:'claimable',amountLamports:'10000'}));
  const urls=[];
  const outcome=await claimAll({session,ensureSession:async()=>true,assertCurrent(){},load:async()=>rows,
   request:async(url,options)=>{
    urls.push(url);assert.deepEqual(options,{method:'POST',body:{}});
    rows=[];
    return {data:{mint,wallet,level,collections:signatures.slice(0,2),amountLamports:'20000',status:'finalized',signature:'batch-payment'}};
   }});
  assert.deepEqual(urls,[`/api/tokens/${mint}/${batch}`]);assert.equal(outcome.paidLamports,20000n);
 });
 test(`${kind} Claim All keeps a scoped durable Standard original pending before its signature is known`,async()=>{
  const collectionSignature=signatures[0],amountLamports='10000';
  const row={mint,level,collectionSignature,amountLamports,status:'claimable',claimMode:standard};
  const proof={source:standard,mint,wallet,recipient:wallet,level,collectionSignature,amount:amountLamports,
   status:pending,originalOnly:true,signature:null};
  const run=patch=>claimAll({session,load:async()=>[row],ensureSession:async()=>true,assertCurrent(){},
   request:async()=>({data:{...proof,...patch}})});
  const outcome=await run({});
  assert.equal(outcome.pending,1);assert.equal(outcome.paidLamports,0n);assert.deepEqual(outcome.failures,[]);
  for(const patch of [{source:undefined},{signature:undefined},{originalOnly:false},{wallet:'other'},{collectionSignature:'other'}]){
   const refused=await run(patch);
   assert.equal(refused.pending,0);assert.equal(refused.failures.length,1);assert.equal(refused.paidLamports,0n);
  }
 });
}

test('the grouped paired wallet relay finishes before the first individual Standard approval',async()=>{
 const collectionSignature=signatures[0],pairedMint='9'.repeat(44);
 const events=[];
 const approve=async data=>{
  events.push('approve '+data.mint);
  return {walletSignedTransaction:'approval '+data.mint};
 };
 const together=sequenceClaimApprovals(createClaimTogether(rows=>Promise.all(rows.map(approve)),2),2);
 const request=async(path,{body})=>{
  const paired=path===`/api/tokens/${pairedMint}/paired-claim/creator`;
  assert(paired||path===`/api/tokens/${mint}/v3-creator-wallet-payout/${collectionSignature}`);
  const payMint=paired?pairedMint:mint;
  if(!Object.keys(body).length){
   events.push('prepare '+payMint);
   return {data:{status:'awaiting-wallet-signature',transaction:'unsigned',mint:payMint}};
  }
  assert.deepEqual(body,{walletSignedTransaction:'approval '+payMint});
  events.push('relay '+payMint);
  return {data:paired?{mint:pairedMint,kind:'creator',status:'paid',amountUnits:'2000000'}
   :{mint,recipient:wallet,collectionSignature,amount:'10000',status:'finalized',balanceDeltaVerified:true,signature:'creator-payment'}};
 };
 const shared={session,together,request,ensureSession:async()=>true,assertCurrent(){}};
 const [creator,paired]=await Promise.all([
  claimAllCreatorFees({...shared,requestStandard:walletPaying(request,approve),
   load:async()=>[{mint,claimMode:standard,collectionSignature,status:'claimable',amountLamports:'10000'}]}),
  claimAllPaired({...shared,kind:'creator',load:async()=>({claims:[{
   kind:'creator',mint:pairedMint,symbol:'USDC',decimals:6,earnedUnits:'2000000',claimableUnits:'2000000',claimedUnits:'0',
  }]})}),
 ]);
 assert.deepEqual(events,[
  'prepare '+pairedMint,'approve '+pairedMint,'relay '+pairedMint,'prepare '+mint,'approve '+mint,'relay '+mint,
 ]);
 assert.equal(creator.paidLamports,10000n);assert.deepEqual(paired.paidText,['2 USDC']);
});

test('referral Claim All checks pending SOL and SPL originals through a bounded GET refresh',async()=>{
 const path=`/api/trade-referrals/claims?wallet=${wallet}`,posts=[],toasts=[];
 const originals=[
  {quoteId:'pending-sol',quoteMint:sol,quoteDecimals:9,amountLamports:'123',asset:'SOL'},
  {quoteId:'pending-spl',quoteMint:'8'.repeat(44),quoteDecimals:6,asset:'USDC'},
  {quoteId:'still-pending',quoteMint:sol,quoteDecimals:9,amountLamports:'123',asset:'SOL'},
 ].map(row=>({...row,source:'app-trade-fee',recipient:wallet,mint,level:2,amountRaw:'123',status:pending}));
 let reads=0,prompts=0;
 const appState={APP_CLUSTER:'devnet',serviceFeeConfig:{tradeReferrals:{claimsEnabled:true}},
  walletSignIn:{ensure:async()=>{prompts++;throw Error('Unexpected wallet approval');}},
  assertWalletSessionCurrent(){},showToast:text=>toasts.push(text),
  async apiRequest(url,options){
   if(url===path){
    assert.equal(options?.method??'GET','GET');reads++;
    if(reads>1)assert(options?.signal instanceof AbortSignal);
    // An original temporarily appearing claimable is never an invitation to resubmit.
    const claims=reads===1?originals:originals.map((row,index)=>({...row,status:['paid','claimable',pending][index]}));
    return {available:true,data:{wallet,claims}};
   }
   if(url===`/api/paired-claims?wallet=${wallet}`)return {data:{wallet,claims:[]}};
   posts.push([url,options]);throw Error('Unexpected financial request');
  },
 };
 await claimReferralsEverywhere({appState,session,format:lamportsToSol,loadSol:async()=>[]});
 assert.equal(reads,2);assert.deepEqual(posts,[]);assert.equal(prompts,0);
 assert.match(toasts.join(' '),/1 payout is still being verified/);
});
