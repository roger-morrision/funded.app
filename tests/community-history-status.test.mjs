import test from 'node:test';import assert from 'node:assert/strict';
import {createRewardStatusRoutes} from '../server/routes/reward-status.mjs';
const launches=Object.fromEntries(['migration','qa'].map(mint=>[mint,{mint,cluster:'devnet',onchainVerified:true,pumpFeeRoute:{scope:'per-mint-v3',verified:true}}]));
async function status({indexStatus='verified',qaAllowed=true}={}){
 const state={launches:structuredClone(launches)};if(!qaAllowed)state.launches.qa.onchainVerified=false;
 const rewards={communityClaimIndex:{status:indexStatus,drops:['migration','qa'].map(mint=>({mint,claimCount:1,claimedBaseUnits:'10'}))},communityDrops:{migration:{snapshotBasis:'pump-migration'},qa:{snapshotBasis:'devnet-qa-cutoff'}}};
 const handle=createRewardStatusRoutes({store:{read:async()=>state},automaticRewardStore:{read:async()=>rewards},solanaCluster:'devnet',clientKey:()=>'',env:{},readProgramReadiness:async()=>({ready:false}),readBuybackDashboard:async()=>({status:'unavailable'}),respond:(res,status,body)=>Object.assign(res,{status,body})});
 const res={};await handle({method:'GET'},res,new URL('https://fixture.invalid/api/rewards/automatic'));assert.equal(res.status,200);return res.body;
}
test('migration history does not hide a separately verified QA claim, or establish current readiness',async()=>{
 const result=await status();assert.equal(result.modes.community,'verified-token-airdrop-cycle');
 assert.equal(result.routeReadiness.community.qaClaimVerified,true);
 assert.equal(result.routeReadiness.community.ready,false);assert.equal(result.routeReadiness.community.executionReady,false);
});
test('unverified indexes and unverified mint identities cannot establish QA claim history',async()=>{
 assert.equal((await status({indexStatus:'unavailable'})).routeReadiness.community.qaClaimVerified,false);
 assert.equal((await status({qaAllowed:false})).routeReadiness.community.qaClaimVerified,false);
});
