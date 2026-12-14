import test from 'node:test';
import assert from 'node:assert/strict';
import {NATIVE_MINT} from '@solana/spl-token';
import {generationBoundaryFixture} from './helpers/devnet-generation-boundary-fixture.mjs';
import {dailyBonusWork} from '../server/daily-bonus-queue.mjs';
import {buildDailyBonusSnapshot} from '../server/daily-bonus.mjs';
import {readBonusReferralTrades} from '../server/daily-bonus-referrals.mjs';
import {scanPairedBonusSettlements} from '../server/daily-bonus-paired-scan.mjs';
import {processPairedBonusConversion} from '../server/daily-bonus-paired-worker.mjs';
import {fundPairedBonusSources} from '../server/daily-bonus-paired-funding.mjs';
import {createDailyBonusService} from '../server/daily-bonus-service.mjs';
import {payDailyBonusLeaves} from '../server/daily-bonus-payments.mjs';
import {reconcileXFundingRows} from '../server/x-funding-reconciler.mjs';
import {rewardAddresses} from '../server/automatic-reward-chain.mjs';
import {SOLANA_GENESIS} from '../solana-network.js';
import {selectUnavailableGeneration} from './helpers/devnet-generation-boundary-fixture.mjs';
import {verifyBonusSnapshotRevision} from '../server/daily-bonus-reconciliation.mjs';
import {startV3PairedTokenWorker} from '../server/v3-paired-token-worker.mjs';
import {createDailyBonusUsdEvidenceIndex} from '../server/daily-bonus-usd-index.mjs';
import {createGenerationDailyCheckpoint,createGenerationDailyObservation} from '../server/devnet-generation-daily-boundary.mjs';

const day='2026-12-01',at=Date.parse(`${day}T01:00:00Z`)/1000,now=at+86400;
function dailyFixture(){
 const f=generationBoundaryFixture(),source={signature:'native-collection',settlementSignature:'native-settlement',mint:f.mint,creator:String(f.keys.wallet.publicKey),blockTime:at,finalized:true,amountLamports:'10000',communityLamports:'1000',dailyBonusVersion:1};
 source.settlementBlockTime=at;
 const evidence={collections:[source],trades:[],coverage:[{mint:f.mint,complete:true}]};
 const launch={mint:f.mint,cluster:'devnet',onchainVerified:true,createdTimestamp:at,pumpFeeRoute:{scope:'per-mint-v3',programId:f.programId,protocolSplit:{agencyPercent:1}},feeDistribution:{fixedFunded:{communityRewards:{dailyBonus:{version:1}}}}};
 return{...f,source,evidence,launch};
}
test('Daily queue rejects copied admission before imported timestamps can create missing-window or pending work',async()=>{
 const f=dailyFixture();await assert.rejects(Promise.resolve().then(()=>dailyBonusWork({app:{launches:{[f.mint]:f.launch}},ledger:{},now,generation:f.generation,store:f.store,rewardStore:f.store})),/generation|admission/i);
});
test('direct immutable Daily evidence assembly rejects copied admission instead of accepting mixed old budget sources',()=>{
 const f=dailyFixture();assert.throws(()=>buildDailyBonusSnapshot({...f.evidence,day,now,programId:f.programId,generation:f.generation}),/generation|admission/i);
});
test('Daily app-fee scoring refuses copied event membership on an external traded asset before producing scores',async()=>{
 const f=dailyFixture(),quote={id:'q',cluster:'devnet',mint:f.mint,trader:String(f.keys.wallet.publicKey),upline:[String(f.keys.eligible.publicKey)],feeRaw:'1000',quoteMint:String(NATIVE_MINT),quoteDecimals:9,createdAt:new Date(at*1000).toISOString(),expiresAt:new Date((at+30)*1000).toISOString()};
 const state={appTradeReferralQuotes:{q:quote},appTradeReferralReceipts:{q:{quote,signature:'native-fee',finalized:true}}};
 await assert.rejects(readBonusReferralTrades({state,generation:f.generation,connection:{},cluster:'devnet',window:{start:at-1,end:at+1},referralScoring:'three-level-full-fees-v1',assertCoverage:()=>({complete:true}),verifyReceipt:async()=>({...quote,signature:'native-fee',finalized:true,blockTime:at})}),/generation|admission/i);
});
test('direct paired settlement scan refuses imported source before history reads or new entitlement persistence',async()=>{
 const f=dailyFixture();let reads=0;f.connection.getSignaturesForAddress=async()=>{reads++;return[];};
 await assert.rejects(scanPairedBonusSettlements({...f,mint:f.mint,quoteMint:String(NATIVE_MINT),createdTimestamp:at}),/generation|admission/i);assert.equal(reads,0);assert.equal(f.effects.writes,0);
});
test('direct paired conversion and funding refuse copied managed source before prepared intent acquisition',async()=>{
 for(const run of [processPairedBonusConversion,fundPairedBonusSources]){const f=dailyFixture();await assert.rejects(run({...f,quoteMint:String(NATIVE_MINT),launch:f.launch,keeper:f.authority}),/generation|admission/i);assert.deepEqual(f.state,{});assert.equal(f.effects.sign+f.effects.send+f.effects.writes,0);}
});
test('direct Daily payment refuses before reading or mutating an imported distributing plan',async()=>{
 const f=dailyFixture();let reads=0;await assert.rejects(payDailyBonusLeaves({...f,plan:{mint:f.mint,manifest:{leaves:[]}},rewardStore:f.store,source:f.source,snapshot:{sources:[f.source]},day,cluster:'devnet',now:()=>now,readLedger:async()=>{reads++;return{dailyBonusSnapshots:{[day]:{payouts:{[f.source.signature]:{payments:{}}}}}};}}),/generation|admission/i);assert.equal(reads,0);assert.equal(f.effects.writes,0);
});
test('Daily service refuses copied generation before chain readiness or snapshot mutation',async()=>{
 const f=dailyFixture();let reads=0;const service=createDailyBonusService({...f,rewardStore:f.store,cluster:'devnet',now:()=>now,payoutEnabled:true,readEvidence:async()=>f.evidence,chainFactory:()=>({readiness:async()=>{reads++;return{constrainedPayouts:true};}})});
 await assert.rejects(service.capture(day),/generation|admission/i);assert.equal(reads,0);assert.equal(f.effects.writes,0);
});
test('inactive Daily queue remains synchronous and ordinary source allocation stays exact',()=>{
 const f=dailyFixture(),queue=dailyBonusWork({app:{launches:{[f.mint]:f.launch}},ledger:{},now});assert.equal(typeof queue.then,'undefined');assert.equal(queue.eligible,true);
 const snapshot=buildDailyBonusSnapshot({...f.evidence,day,now,programId:f.programId});assert.equal(snapshot.sources.length,1);assert.equal(snapshot.sources[0].amountLamports,'1000');assert.equal(snapshot.sources[0].payableLamports,'167');assert.equal(snapshot.sources[0].retainedLamports,'833');
});
test('historical X funding proof inspection cannot publish an imported old batch as a new entitlement',async()=>{
 const f=dailyFixture(),recipient=String(rewardAddresses({programId:f.programId,authority:f.authority.publicKey,mint:f.mint}).vault);
 const batch={withdrawalId:'ab'.repeat(32),totalAmount:'30',sources:[{source:'a',amount:'10'},{source:'b',amount:'20'}]};
 const row=amount=>({mint:f.mint,batch,amount,status:'verification-pending',signature:'native-history',recipient,startedAt:new Date(0).toISOString()});
 Object.assign(f.state,{launches:{[f.mint]:f.launch},v3CreatorRewardFunding:{a:row('10'),b:row('20')}});let nativeReads=0;
 const before=structuredClone(f.state),result=await reconcileXFundingRows({...f,logger:{log(){},error(){}},loadFunding:async()=>{nativeReads++;return{signature:'native-history',amount:'30',recipient,balanceDeltaVerified:true,cluster:'devnet',genesisHash:SOLANA_GENESIS.devnet};}});
 assert.equal(nativeReads,1);assert.deepEqual(result,[]);assert.deepEqual(f.state,before);assert.equal(f.effects.writes,0);
});
test('selected generation keeps immutable historical Daily verification observational while new capture refuses',async t=>{
 const f=dailyFixture(),snapshot=buildDailyBonusSnapshot({...f.evidence,day,now,programId:f.programId});selectUnavailableGeneration(t);
 assert.doesNotThrow(()=>verifyBonusSnapshotRevision({snapshot}));let readiness=0;
 const service=createDailyBonusService({...f,generation:undefined,rewardStore:f.store,cluster:'devnet',now:()=>now,payoutEnabled:true,chainFactory:()=>({readiness:async()=>{readiness++;return{constrainedPayouts:true};}})});
 await assert.rejects(service.capture(day),/generation|policy|admission/i);assert.equal(readiness,0);assert.equal(f.effects.writes,0);
});
test('paired worker refuses copied generation before custody loading and Mainnet stays inactive',()=>{
 const f=dailyFixture();let custody=0;const input={solanaCluster:'devnet',solanaRpcUrl:'http://127.0.0.1:1',store:f.store,automaticRewardStore:f.store,v3AuthorityKeypair:()=>{custody++;return f.authority;},env:{FUNDED_V3_PAIRED_TOKEN_WORKER_ENABLED:'true',FUNDED_V3_FEE_ROUTER_PROGRAM_ID:f.programId,FUNDED_V3_PROGRAM_DATA_SHA256:f.approvedHash},generation:f.generation};
 assert.throws(()=>startV3PairedTokenWorker(input),/generation|admission/i);assert.equal(custody,0);
 assert.equal(startV3PairedTokenWorker({...input,solanaCluster:'mainnet-beta',generation:undefined}),null);assert.equal(custody,0);
});
test('inactive historical X funding finalization retains captured legacy original bytes and evidence',async()=>{
 const f=dailyFixture(),recipient=String(rewardAddresses({programId:f.programId,authority:f.authority.publicKey,mint:f.mint}).vault),batch={withdrawalId:'ab'.repeat(32),totalAmount:'10',sources:[{source:'a',amount:'10'}]};
 const original={mint:f.mint,batch,amount:'10',status:'verification-pending',signature:'legacy-native',recipient,startedAt:new Date(0).toISOString(),signedTransaction:'exact-retained-legacy-original',originalEvidence:{messageHash:'a'.repeat(64)}};
 Object.assign(f.state,{launches:{[f.mint]:f.launch},v3CreatorRewardFunding:{a:original}});
 const result=await reconcileXFundingRows({...f,generation:undefined,logger:{log(){},error(){}},loadFunding:async()=>({signature:'legacy-native',amount:'10',recipient,balanceDeltaVerified:true,cluster:'devnet',genesisHash:SOLANA_GENESIS.devnet})});
 assert.deepEqual(result,['legacy-native']);assert.equal(f.state.v3CreatorRewardFunding.a.signedTransaction,original.signedTransaction);assert.deepEqual(f.state.v3CreatorRewardFunding.a.originalEvidence,original.originalEvidence);
});
test('USD evidence composition rejects copied generation before temporary checkpoint or quote work',async()=>{
 const f=dailyFixture(),read=createDailyBonusUsdEvidenceIndex({generation:f.generation,store:f.store,rewardStore:f.store,readPrice:f.prepare});
 await assert.rejects(read({connection:f.connection,state:f.state,programId:f.programId,cluster:'devnet',day,now,eligibilityBasis:'settlement-time-v1'}),/generation|admission/i);assert.deepEqual(f.state,{});assert.equal(f.effects.prepare+f.effects.writes,0);
});
test('isolated checkpoint factory clones seeds drafts results and read snapshots without forwarding callbacks',async()=>{
 const seed={nested:{value:1}},checkpoint=createGenerationDailyCheckpoint(seed);seed.nested.value=2;
 assert.equal((await checkpoint.read()).nested.value,1);let draft;
 const result=await checkpoint.update(state=>{draft=state;state.nested.value=3;return state.nested;});draft.nested.value=4;result.value=5;
 const snapshot=await checkpoint.read();assert.equal(snapshot.nested.value,3);snapshot.nested.value=6;assert.equal((await checkpoint.read()).nested.value,3);
 assert.throws(()=>createGenerationDailyCheckpoint({read:async()=>({}),update:async()=>{}}),/plain data|store methods/i);
});
test('observation registration refuses caller stores and copied memory APIs even without an active generation',async()=>{
 const f=dailyFixture(),memory=createGenerationDailyCheckpoint();
 for(const checkpointStore of [f.store,{...f.store},{read:()=>f.store.read(),update:fn=>f.store.update(fn)},{...memory},Object.create(memory)]){
  await assert.rejects(createGenerationDailyObservation({checkpointStore}),/owned|isolated|checkpoint/i);
 }
 assert.equal(f.effects.writes,0);await assert.rejects(createGenerationDailyObservation({checkpointStore:memory}),/registration|checkpoint/i);
 const observed=await createGenerationDailyObservation();assert.equal(observed.observation,null);assert.equal(Object.isFrozen(observed.checkpointStore),true);
});
