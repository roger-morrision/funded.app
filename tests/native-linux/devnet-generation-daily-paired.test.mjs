// Actual private PG/FILE generation; maintained native fee verifier consumes
// synthetic finalized RPC data. This is proof-only, never financial activation.
import test from 'node:test';
import assert from 'node:assert/strict';
import {generationSourceFixture,sourceKey} from '../helpers/devnet-generation-source-fixture.mjs';
import {tradeEventFixture} from '../helpers/devnet-generation-trade-event.mjs';
import {readBonusReferralTrades} from '../../server/daily-bonus-referrals.mjs';
import {requireGenerationDailySource,admitGenerationDailyEvidence} from '../../server/devnet-generation-daily-boundary.mjs';
import {verifyAppTradeReferralReceipt} from '../../server/app-trade-referral-receipt.mjs';
import {createDailyBonusUsdEvidenceIndex} from '../../server/daily-bonus-usd-index.mjs';
import {allocateTradeReferralFee} from '../../app-trade-referrals.js';
import * as dailyBoundary from '../../server/devnet-generation-daily-boundary.mjs';
import {scanPairedBonusSettlements} from '../../server/daily-bonus-paired-scan.mjs';
import {ownProcessStore} from '../../server/process-store-ownership.mjs';
import {NATIVE_MINT} from '@solana/spl-token';

function input(f,event,state){return{generation:f.generation,connection:f.connection,state,cluster:'devnet',window:{start:event.transaction.blockTime-1,end:event.transaction.blockTime+1},referralScoring:'three-level-full-fees-v1'};}
test('actual native app fee membership scores an external old asset without admitting its old managed vault',async t=>{
 const f=await generationSourceFixture(t),event=await tradeEventFixture(f);
 await f.store.update(state=>{state.appTradeReferralQuotes[event.quote.id]=event.quote;});
 const receipt=await f.generation.verifyTradeFeeSource({quoteId:event.quote.id,signature:event.signature});
 await f.store.update(state=>{state.appTradeReferralReceipts[event.quote.id]=receipt;f.generation.bindTradeFeeSource(state,{quoteId:event.quote.id,verifiedReceipt:receipt});});
 const state=await f.store.read(),result=await readBonusReferralTrades(input(f,event,state));
 assert.equal(Object.keys(state.launches).length,0);assert.equal(result.referralTrades.length,1);assert.equal(result.referralTrades[0].feeRaw,'10000000');assert.equal(result.referralTrades[0].amountLamports,'10000000');
 assert.deepEqual(result.referralTradeCoverage,[{mint:event.quote.mint,complete:true,scope:'app-fee-quote-receipts'}]);
 const source=state.devnetGenerationSources['app-trade-fee:'+event.quote.id],membership=result.referralTrades[0].generationSource;
 assert.deepEqual(membership.source,source.key);assert.equal(membership.sourceHash,source.sourceHash);assert.equal(membership.nativeSlot,event.transaction.slot);assert.equal(membership.nativeSignature,event.signature);
 const supplied=structuredClone(state),quote={...event.quote,upline:[sourceKey(25)]};Object.assign(quote,allocateTradeReferralFee({feeRaw:quote.feeRaw,trader:quote.trader,upline:quote.upline,policy:quote.policy}));
 supplied.appTradeReferralQuotes[event.quote.id]=quote;supplied.appTradeReferralReceipts[event.quote.id].quote=quote;
 await assert.rejects(readBonusReferralTrades(input(f,event,supplied)),/frozen|quote|source|evidence/i);
 await assert.rejects(requireGenerationDailySource({generation:f.generation,store:f.store,rewardStore:f.rewardStore,mint:event.quote.mint,operation:'fund',intentId:'daily-old-vault',intent:{mint:event.quote.mint}}),error=>error.status===503);
 await assert.rejects(admitGenerationDailyEvidence({generation:f.generation,store:f.store,rewardStore:f.rewardStore,intentId:'daily-scoring-only',evidence:{collections:[],trades:[],coverage:[],...result}}),error=>error.status===503);
});
test('native historical fee verification cannot turn a copied finalized receipt into Daily event membership',async t=>{
 const f=await generationSourceFixture(t),event=await tradeEventFixture(f);
 await f.store.update(state=>{state.appTradeReferralQuotes[event.quote.id]=event.quote;});
 const receipt=await verifyAppTradeReferralReceipt({connection:f.connection,quote:event.quote,signature:event.signature});assert.equal(receipt.finalized,true);
 const historical=await f.store.read();historical.appTradeReferralReceipts[event.quote.id]=receipt;
 await assert.rejects(readBonusReferralTrades(input(f,event,historical)),/membership|source/i);
 assert.equal(Object.keys((await f.store.read()).devnetGenerationSources||{}).length,0);
});
test('actual generation base stores bind isolated provisional USD checkpoints without granting monetary authority',async t=>{
 const f=await generationSourceFixture(t),now=1800000000,day=new Date(now*1000).toISOString().slice(0,10),start=Date.parse(`${day}T00:00:00Z`)/1000;
 f.connection.getBlockTime=async()=>now;
 const state=await f.store.read(),beforeFile=await f.rewardStore.read(),args={connection:f.connection,state,programId:f.policy.generation.deployment.programId,cluster:'devnet',day,now,eligibilityBasis:'settlement-time-v1',provisional:true,window:{start,end:now}};
 const readPrice=async()=>assert.fail('An empty observed cohort requires no price call.');
 const read=createDailyBonusUsdEvidenceIndex({generation:f.generation,store:f.store,rewardStore:f.rewardStore,readPrice}),result=await read(args);
 assert.equal(result.complete,true);assert.deepEqual(result.collections,[]);assert.deepEqual(await f.store.read(),state);assert.deepEqual(await f.rewardStore.read(),beforeFile);
 const copied=createDailyBonusUsdEvidenceIndex({generation:f.generation,store:{...f.store},rewardStore:f.rewardStore,readPrice});
 await assert.rejects(copied(args),/actual|store|owned|process/i);
 await assert.rejects(requireGenerationDailySource({generation:f.generation,store:f.store,rewardStore:f.rewardStore,mint:f.policy.generation.quarantine.managedSourceMints[0],operation:'fund',intentId:'provisional-not-funding',intent:result}),error=>error.status===503);
});
test('observation cannot persist a quarantined source through actual PG or forwarded checkpoint aliases',async t=>{
 const f=await generationSourceFixture(t),mint=f.policy.generation.quarantine.managedSourceMints[0],key=`devnet:${mint}:${NATIVE_MINT}`,before=await f.store.read();
 const forwarded={read:()=>f.store.read(),update:fn=>f.store.update(fn)};
 for(const checkpointStore of [forwarded,f.store,ownProcessStore(f.store),{...f.store},Object.create(f.store)]){
  let observation;try{observation=await dailyBoundary.createGenerationDailyObservation({generation:f.generation,store:f.store,rewardStore:f.rewardStore,checkpointStore});}
  catch(error){assert.match(error.message,/isolated|checkpoint|observation|memory/i);continue;}
  await scanPairedBonusSettlements({generation:f.generation,observation,store:checkpointStore,connection:{getSignaturesForAddress:async()=>[]},programId:f.policy.generation.deployment.programId,mint,quoteMint:String(NATIVE_MINT),createdTimestamp:1});
  assert.equal((await f.store.read()).v3TokenBonusScans?.[key],undefined,'Observation must not persist an old source into actual PG.');
 }
 assert.deepEqual(await f.store.read(),before);
});
test('owned memory checkpoint methods cannot be swapped across awaited observation or scan boundaries',async t=>{
 const f=await generationSourceFixture(t),before=await f.store.read(),mint=f.policy.generation.quarantine.managedSourceMints[0],key=`devnet:${mint}:${NATIVE_MINT}`;
 const {checkpointStore,observation}=await dailyBoundary.createGenerationDailyObservation({generation:f.generation,store:f.store,rewardStore:f.rewardStore});
 assert.equal(Reflect.set(checkpointStore,'read',()=>f.store.read()),false);
 for(const alias of [{...checkpointStore},Object.create(checkpointStore),ownProcessStore(checkpointStore),new Proxy(checkpointStore,{})])await assert.rejects(dailyBoundary.createGenerationDailyObservation({generation:f.generation,store:f.store,rewardStore:f.rewardStore,checkpointStore:alias}),/owned|isolated|checkpoint/i);
 let entered,release;const started=new Promise(resolve=>entered=resolve),gate=new Promise(resolve=>release=resolve);
 const scan=scanPairedBonusSettlements({generation:f.generation,observation,store:checkpointStore,connection:{getSignaturesForAddress:async()=>{entered();await gate;return[];}},programId:f.policy.generation.deployment.programId,mint,quoteMint:String(NATIVE_MINT),createdTimestamp:1});
 await started;
 for(const name of ['read','update','transaction'])assert.equal(Reflect.set(checkpointStore,name,fn=>f.store.update(fn)),false);
 assert.throws(()=>Object.defineProperty(checkpointStore,'update',{value:fn=>f.store.update(fn)}),TypeError);release();assert.equal((await scan).complete,true);
 assert.equal((await checkpointStore.read()).v3TokenBonusScans[key].backfillComplete,true);assert.deepEqual(await f.store.read(),before);
 await assert.rejects(admitGenerationDailyEvidence({generation:f.generation,store:f.store,rewardStore:f.rewardStore,intentId:'memory-not-a-financial-grant',evidence:{collections:[{mint,signature:'old-source'}],trades:[],coverage:[]}}),error=>error.status===503);
});
