import test from 'node:test';
import assert from 'node:assert/strict';
import {reconcileActivitySettlements} from '../scripts/devnet-e2e/settlement-reconciliation.mjs';
import {FlowScheduledError} from '../scripts/devnet-e2e/flow.mjs';

function fixture(){
  const mint='4mqjt6CEeTA7C7pRAEo1QDq9yS3o53st5bh9PnPsNNd1',programId='9E7wuzUbNLpauYH5BR6qPmg6mjb5qsZJW96zjLJELfCf';
  const collection='collection',settlement='settlement';
  const plan={status:'allocated-not-funded',sourceCollectionSignature:collection,settlementSignature:settlement,
    mint,programId,allocationVersion:2,creatorPoolBeforeLamports:'0',creatorPoolAfterLamports:'202878',
    grossLamports:'253598',creatorPoolLamports:'202878',
    creatorDirected:{walletLamports:'126798',holderLamports:'76079',xLamports:'0',xUserId:null,xHandle:null},
    protocol:{operationsLamports:'20287',referralLamports:['1521','633','380'],communityLamports:'10143',buybackLamports:'12679'},
    agency:{amountLamports:'5071',status:'allocated-not-executed'}};
  const launch={mint,cluster:'devnet',onchainVerified:true,pumpFeeRoute:{scope:'per-mint-v3',programId,initialAuthority:'authority',protocolSplit:{agencyPercent:10}},
    feeDistribution:{creatorDirected:{shares:{creatorWalletPercent:50,holderAirdropPercent:30,solClaimPercent:0},recipients:{}}}};
  const ctx={state:{launch:{registered:launch}},config:{programId},chain:{connection:{}}};
  const activity={collections:[{signature:collection,collectedLamports:'253598'}],overview:{collections:[{signature:collection,settlement:'finalized',allocationPlan:plan}]}};
  const proof={signature:settlement,mint,expectedLamports:'253598',allocationModel:'carry',
    categoryLamports:['202878','20287','1521','633','380','10143','12679','5071'],
    position:{creatorPoolBeforeLamports:'0',creatorPoolAfterLamports:'202878'}};
  const dependencies={collectionProof:async()=>({signature:collection,expectedLamports:253598n,claimId:Buffer.alloc(32)}),settlementProof:async()=>proof};
  return{mint,ctx,activity,proof,dependencies,plan};
}

test('Devnet settlement reconciliation includes proven agency and both rounding carries instead of requiring receiver cards to sum to gross',async()=>{
  const f=fixture();assert.deepEqual(await reconcileActivitySettlements(f.ctx,f.mint,f.activity,f.dependencies),{
    collected:'253598',allocated:'253592',agency:'5071',categoryCarry:'6',directedCarry:'1',
    signatures:[{collection:'collection',settlement:'settlement'}]});
});

test('Devnet settlement reconciliation rejects changed amounts, foreign identity, duplicate sources and missing finalized proofs',async()=>{
  for(const mutate of [f=>f.plan.agency.amountLamports='5072',f=>f.plan.mint='other',
    f=>f.activity.collections.push({...f.activity.collections[0]}),f=>f.dependencies.settlementProof=async()=>null,
    f=>f.dependencies.collectionProof=async()=>null,f=>delete f.proof.position,
    f=>f.plan.creatorDirected.walletLamports='126799']){
    const f=fixture();mutate(f);await assert.rejects(reconcileActivitySettlements(f.ctx,f.mint,f.activity,f.dependencies));
  }
});

test('Devnet settlement reconciliation reports pending settlement without claiming acceptance or invoking a proof loader',async()=>{
  const f=fixture();f.activity.overview.collections[0].settlement='pending';
  f.dependencies.collectionProof=()=>{throw Error('must not load');};
  await assert.rejects(reconcileActivitySettlements(f.ctx,f.mint,f.activity,f.dependencies),FlowScheduledError);
});
