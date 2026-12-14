// Source loader fixtures below are synthetic; post-funding chain, SDK crypto,
// account layouts, wallet approvals, native receipts and durable store are real.
import assert from'node:assert/strict';import{mkdtemp,rm,realpath}from'node:fs/promises';import{tmpdir}from'node:os';import{join,dirname}from'node:path';
import bs58 from'bs58';import{Transaction}from'@solana/web3.js';import{createAutomaticRewardStore}from'../../server/automatic-reward-store.mjs';import{createV3XClaimRoutes}from'../../server/routes/v3-x-claims.mjs';import{v3AllocationPlan}from'../../server/v3-allocation-plan.mjs';import{xWalletChainFixture}from'./x-wallet-chain-fixture.mjs';
import {allocationAuditHash} from '../../server/allocation-audit-hash.mjs';
export async function xWalletRouteFixture(t,{repository=null,residual=false,routeOverrides={}}={}){
 t.mock.method(globalThis,'fetch',async()=>assert.fail('No external network.'));const source=bs58.encode(new Uint8Array(64).fill(9)),fundingSignature=bs58.encode(new Uint8Array(64).fill(7)),f=xWalletChainFixture({sourceId:source,fundingSignature}),mint=String(f.mint),wallet=String(f.wallet.publicKey),programId=String(f.program);
 const launch={mint,cluster:'devnet',onchainVerified:true,xUserId:'123',creatorWallet:wallet,pumpFeeRoute:{scope:'per-mint-v3',programId,initialAuthority:String(f.authority.publicKey)},feeDistribution:{creatorDirected:{shares:{creatorWalletPercent:60,holderAirdropPercent:0,solClaimPercent:20},recipients:{xAccount:'@synthetic'}}}};
 const settlement={mint,programId,signature:source,claimId:'a'.repeat(64),expectedLamports:'1000000',categoryLamports:['800000','80000','30000','20000','10000','30000','30000'],position:{settledBeforeLamports:'0',settledAfterLamports:'1000000',policySettledLamports:'1000000',creatorPoolBeforeLamports:'0',creatorPoolAfterLamports:'800000'}};
 const allocationPlan=v3AllocationPlan({launch,settlement:{...settlement,collectionSignature:source,settlementSignature:source}});assert.equal(allocationPlan.creatorDirected.xLamports,'200000');
 let state={launches:{[mint]:launch},collections:{[source]:{signature:source,mint,cluster:'devnet',status:'collected',onchainVerified:true,attribution:'mint-verified',scope:'per-mint-v3',programId,claimId:'a'.repeat(64),collectedLamports:'1000000',router:'synthetic-router'}},v3Settlements:{[source]:{mint,cluster:'devnet',status:'finalized',collectionSignature:source,settlementSignature:source,allocationPlan}},v3CreatorRewardFunding:{[source]:{mint,cluster:'devnet',status:'finalized',signature:fundingSignature,recipient:String(f.a.vault),amount:'200000',balanceDeltaVerified:true,finalizedAt:new Date(1000000).toISOString()}}};
 let claimKey=source;
 if(residual){
  const plan={version:1,status:'reviewed-residual-not-paid',mint,programId,sources:[{collectionSignature:source,settlementSignature:source,originalPlanHash:allocationAuditHash(allocationPlan),target:allocationPlan,releasedLamports:['0','0','0'],unreleasedLamports:['walletLamports','holderLamports','xLamports'].map(field=>allocationPlan.creatorDirected[field])}]};
  const hash=allocationAuditHash(plan);state.v3AllocationResidualPlans={[hash]:{actor:'audit',approvedAt:new Date().toISOString(),plan:{...plan,hash}}};
  claimKey=`${source}:residual:${hash}`;state.v3CreatorRewardFunding[claimKey]={...state.v3CreatorRewardFunding[source],residualPlanHash:hash};
 }
 const memoryStore={read:async()=>structuredClone(state),update:async fn=>{const draft=structuredClone(state),value=await fn(draft);state=draft;return value;}};
 const store=repository||memoryStore;if(repository)await store.update(current=>Object.assign(current,state));
 const base=await realpath(tmpdir()),dir=await mkdtemp(join(base,'x-wallet-route-'));t.after(async()=>{const p=await realpath(dir);assert.equal(dirname(p),base);await rm(p,{recursive:true});});const rewardStore=createAutomaticRewardStore(join(dir,'reward.json'));f.getPlan=async()=>(await rewardStore.read()).schedules[f.plan.id];
 let currentWallet=wallet,currentUser='123',response;
 const routeOptions={store,rewardStore,solanaCluster:'devnet',solanaRpcUrl:'https://offline.invalid',xSession:async()=>({user:{id:currentUser}}),referralSession:async()=>({wallet:currentWallet,expiresAt:Date.now()+120000}),v3AuthorityKeypair:()=>f.signer,originAllowed:()=>true,
  connectionFactory:()=>f.connection,env:{FUNDED_V3_X_CLAIMS_ENABLED:'true',FUNDED_V3_FEE_ROUTER_PROGRAM_ID:programId,FUNDED_V3_PROGRAM_DATA_SHA256:f.context.programDataSha256},
  loadSettlement:async()=>settlement,loadFunding:async input=>({cluster:'devnet',signature:fundingSignature,amount:'200000',balanceDeltaVerified:true}),verifyPolicy:async()=>({verified:true,protectedPolicy:true}),
  body:async req=>req.input||{},respond:(_res,status,data)=>{response={status,data};},...routeOverrides};
 let route=createV3XClaimRoutes(routeOptions);
 const post=async(input,{batch=false,step='execute'}={})=>{response=null;await route({method:'POST',input},{},new URL(batch?`/api/tokens/${mint}/v3-x-claim-batch/execute`:`/api/tokens/${mint}/v3-x-claim/${encodeURIComponent(claimKey)}/${step}`,'http://offline'));return response;};
 return{f,store,rewardStore,rewardPath:join(dir,'reward.json'),post,get state(){return state;},setWallet:v=>{currentWallet=v;},setUser:v=>{currentUser=v;},reopen:({store:nextStore,rewardStore:nextReward,signer=f.signer})=>{route=createV3XClaimRoutes({...routeOptions,store:nextStore,rewardStore:nextReward,v3AuthorityKeypair:()=>signer});}};
}
