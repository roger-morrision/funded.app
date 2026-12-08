import test from 'node:test';
import assert from 'node:assert/strict';
import {freshQaBonusContext,createFreshQaBonusJournaledConnection,createFreshQaBonusReadOnlyStore,assertExactFreshBonusSnapshot,applyReviewedFreshQaBonus} from '../scripts/fresh-native-qa-bonus-devnet.mjs';
import {Keypair,Transaction,SystemProgram} from '@solana/web3.js';
import {buildDailyBonusSnapshot,bonusHash} from '../server/daily-bonus.mjs';
import {BONUS_USD_FEEDS} from '../server/daily-bonus-helius-price.mjs';
import {bonusSchedule,bonusWindowKey} from '../server/daily-bonus-schedule.mjs';
const mint='Cpo1Zn6t6nWJY6ruGhVwUqAS3Q4yXybBftv2VgBvnzv6',source='2'.repeat(88);
const programId='9E7wuzUbNLpauYH5BR6qPmg6mjb5qsZJW96zjLJELfCf',approvedHash='a'.repeat(64);
const trader='8ZCtLWxvBGwniEgybr1k89wS9NSaKrgxF4kPDvGvn1Wk',tradeSignature='6'.repeat(88);
const parents=['7ngaVZdeipr6uZy2inh267PjZLLYFuAfsPoTRZixjJMk','9wFEV3bLscLqvXVYwXMyF5CaniccndLi4fGivSCuYs3R','4yRRW1ikd1JaSzZFCngnx2ChuUHu1FRdRCTS6m5NN42v'];
const start=1796712000;
const schedule=bonusSchedule({cluster:'devnet',env:{FUNDED_DEVNET_QA_MINIMUMS_ENABLED:'true',FUNDED_DEVNET_QA_BONUS_PERIOD_SECONDS:'300',FUNDED_DEVNET_QA_BONUS_MINTS:mint}});
const day=bonusWindowKey(start,schedule);
function fixture(){return{mint,source,tradeSignature,programId,approvedHash,day,now:start+301,
 before:{cluster:'devnet',mint,programId,approvedHash,slot:100,state:{collections:{}},expectedReferralUpline:[...parents],expectedTrader:trader},ledger:{},
 state:{launches:{[mint]:{mint,cluster:'devnet',onchainVerified:true,pumpFeeRoute:{scope:'per-mint-v3',verified:true,programId}}},
  collections:{[source]:{signature:source,mint,cluster:'devnet',scope:'per-mint-v3',programId,status:'collected',onchainVerified:true,
    attribution:'mint-verified',collectedLamports:1000000,slot:101}},
  v3Settlements:{[source]:{collectionSignature:source,mint,cluster:'devnet',status:'finalized',settlementSignature:'3'.repeat(88),
    blockTime:start+10,referralUpline:[...parents],allocationPlan:{protocol:{communityLamports:'40000'}}}},
  v3CommunityFunding:{[source]:{collectionSignature:source,mint,cluster:'devnet',status:'finalized',balanceDeltaVerified:true,amount:'40000',signature:'4'.repeat(88)}}}};}
test('fresh QA bonus selects only the settled source window and a one-mint 300s cohort',()=>{
 const result=freshQaBonusContext(fixture());
 assert.equal(result.day,day);assert.equal(result.schedule.periodSeconds,300);
 assert.deepEqual(result.schedule.mints,[mint]);assert.equal(result.schedule.allMints,undefined);
 assert.equal(result.source,source);
});
test('fresh QA bonus refuses historical, unclosed, foreign or unfunded source windows',()=>{
 for(const mutate of [
  x=>{x.before.state.collections[source]={signature:source};},
  x=>{x.state.collections[source].slot=100;},x=>{x.state.collections[source].status='verification-pending';},
  x=>{x.state.collections[source].collectedLamports=0;},x=>{x.before.approvedHash='b'.repeat(64);},
  x=>{x.state.v3Settlements[source].status='pending';},x=>{x.state.v3Settlements[source].mint='other';},
  x=>{x.now=start+299;},x=>{x.day=bonusWindowKey(start-300,schedule);},
  x=>{x.state.v3CommunityFunding[source].amount='0';},x=>{x.state.v3CommunityFunding[source].amount='40001';},
  x=>{x.state.v3CommunityFunding[source].balanceDeltaVerified=false;},x=>{x.state.v3CommunityFunding[source].collectionSignature='other';},
  x=>{x.before.expectedReferralUpline=[];},x=>{x.state.v3Settlements[source].referralUpline=[];},
 ]){const x=fixture();mutate(x);assert.throws(()=>freshQaBonusContext(x),undefined,mutate.toString());}
});
test('fresh QA bonus refuses a source already assigned to another snapshot',()=>{
 const x=fixture();x.ledger.dailyBonusAssignments={[source]:'b'.repeat(64)};
 assert.throws(()=>freshQaBonusContext(x));
});
test('fresh QA bonus persists each exact signed attempt before the RPC can broadcast it',async()=>{
 const payer=Keypair.generate(),blockhash=Keypair.generate().publicKey.toBase58(),ledger={};
 const rewardStore={read:async()=>structuredClone(ledger),transaction:async change=>change(ledger)};
 const connection={getLatestBlockhash:async()=>({blockhash,lastValidBlockHeight:500}),
  sendRawTransaction:async wire=>{
   const rows=Object.values(ledger.freshQaBonusTransactions||{});assert.equal(rows.length,1);
   assert.equal(rows[0].transactionBase64,Buffer.from(wire).toString('base64'));assert.equal(rows[0].lastValidBlockHeight,500);
   return rows[0].signature;
  }};
 const wrapped=createFreshQaBonusJournaledConnection({connection,rewardStore,context:{source,mint,day},hash:approvedHash,
  authorizeWire:()=>({maxCostLamports:'5000',feeLamports:'5000',rentLamports:'0'}),validateAttempt:(_key,row)=>{assert(Transaction.from(Buffer.from(row.transactionBase64,'base64')).verifySignatures());}});
 await wrapped.connection.getLatestBlockhash('finalized');
 const tx=new Transaction({feePayer:payer.publicKey,recentBlockhash:blockhash}).add(SystemProgram.transfer({fromPubkey:payer.publicKey,toPubkey:Keypair.generate().publicKey,lamports:1}));tx.sign(payer);
 const signature=await wrapped.connection.sendRawTransaction(tx.serialize());
 assert.equal(Object.values(ledger.freshQaBonusTransactions)[0].signature,signature);
});
test('a saved bonus send with an uncertain outcome blocks any replacement broadcast',async()=>{
 const payer=Keypair.generate(),tx=new Transaction({feePayer:payer.publicKey,recentBlockhash:Keypair.generate().publicKey.toBase58()})
  .add(SystemProgram.transfer({fromPubkey:payer.publicKey,toPubkey:Keypair.generate().publicKey,lamports:1}));tx.sign(payer);
 const signature=(await import('bs58')).default.encode(tx.signature),key=`${source}:${signature}`;
 const ledger={freshQaBonusTransactions:{[key]:{source,mint,day,hash:approvedHash,status:'signed',signature,
  feeLamports:'5000',rentLamports:'0',maxCostLamports:'5000',transactionBase64:tx.serialize().toString('base64')}}};
 const rewardStore={read:async()=>structuredClone(ledger),transaction:async change=>change(ledger)};
 const wrapped=createFreshQaBonusJournaledConnection({connection:{getSignatureStatus:async()=>({value:{confirmationStatus:'processed',err:null}})},
  rewardStore,context:{source,mint,day},hash:approvedHash,authorizeWire:()=>({maxCostLamports:'5000'}),validateAttempt:(_key,row)=>assert(Transaction.from(Buffer.from(row.transactionBase64,'base64')).verifySignatures())});
 await assert.rejects(wrapped.reconcile(),/reconcile|uncertain/i);
 assert.equal(ledger.freshQaBonusTransactions[key].status,'signed');
});

test('malformed persisted journals and source-prefix rows refuse before status queries or broadcast',async()=>{
 for(const entries of [[],null,{[source+':signature']:{signature:'signature',status:'signed'}},
  {[source+':signature']:{source,mint,day,hash:approvedHash,signature:'signature',status:'signed',feeLamports:'5000',rentLamports:'0',maxCostLamports:'5000'}}]){
  let queried=0,sent=0;const ledger={freshQaBonusTransactions:entries};
  const journal=createFreshQaBonusJournaledConnection({connection:{getSignatureStatus:async()=>{queried++;},sendRawTransaction:async()=>{sent++;}},
   rewardStore:{read:async()=>JSON.parse(JSON.stringify(ledger)),transaction:async change=>change(ledger)},context:{source,mint,day},hash:approvedHash,
   authorizeWire:()=>({}),validateAttempt:(_key,row)=>{assert(row.transactionBase64,'Missing signed wire.');}});
  await assert.rejects(journal.reconcile());assert.equal(queried,0);assert.equal(sent,0);
 }
});
function snapshotFixture({otherMint=false,usdc=false}={}){
 const x=fixture(),context=freshQaBonusContext(x),at=start+10;
 const priceEvidence={feedAccount:BONUS_USD_FEEDS.SOL.account,feedId:BONUS_USD_FEEDS.SOL.id,source:'helius-finalized-pyth-mainnet-v1',blockTime:at-1,publishTime:at-1,exponent:-6,price:'100000000'};
 const score={quoteMint:'So11111111111111111111111111111111111111112',quoteAsset:'SOL',quoteDecimals:9,amountRaw:'1000000',scoreUsdMicros:'100000',priceEvidence};
 const otherScore=usdc?{quoteMint:'4zMMC9srt5Ri5X14GAgXhaHii3GnPAEERYPJgZJDncDU',quoteAsset:'USDC',quoteDecimals:6,amountRaw:'1000000',scoreUsdMicros:'1000000',
  priceEvidence:{...priceEvidence,feedAccount:BONUS_USD_FEEDS.USDC.account,feedId:BONUS_USD_FEEDS.USDC.id,price:'1000000'}}:score;
 const snapshot=buildDailyBonusSnapshot({day,now:x.now,cluster:'devnet',programId,eligibilityBasis:'settlement-time-v1',
  scoringBasis:'common-usd-v2',referralScoring:'three-level-full-fees-v1',coverage:[{mint,complete:true}],
  referralTrades:[{...score,signature:tradeSignature,quoteId:'fresh',mint,trader,referralUpline:[...parents],blockTime:at,finalized:true,feeRaw:'1000000'},
   ...(otherMint?[{...otherScore,signature:'7'.repeat(88),quoteId:'another-mint',mint:programId,trader,referralUpline:[...parents],blockTime:at,finalized:true,feeRaw:'1000000'}]:[])],
  referralTradeCoverage:[{mint,complete:true,scope:'app-fee-quote-receipts'},...(otherMint?[{mint:programId,complete:true,scope:'app-fee-quote-receipts'}]:[])],
  trades:[{...score,amountRaw:'100000000',scoreUsdMicros:'10000000',signature:tradeSignature,logIndex:0,mint,wallet:trader,blockTime:at,finalized:true}],
  collections:[{...score,signature:source,settlementSignature:'3'.repeat(88),mint,creator:trader,
   referralUpline:[...parents],blockTime:at,settlementBlockTime:at,finalized:true,amountLamports:'1000000',communityLamports:'40000',dailyBonusVersion:1}]});
 return{context,snapshot};
}
test('exact fresh bonus review keeps real source allocation and rejects changed window or scoring policy',()=>{
 const {context,snapshot}=snapshotFixture();
 assert.equal(assertExactFreshBonusSnapshot(snapshot,context).totalAmount,'26666');
 for(const mutate of [x=>{x.policy.periodSeconds=86400;},x=>{x.start-=300;},
  x=>{x.eligibilityBasis='collection-time-v1';},x=>{x.policy.referralScoring='direct-v1';}]){
  const changed=structuredClone(snapshot);mutate(changed);const{hash,...body}=changed;changed.hash=bonusHash(body);
  assert.throws(()=>assertExactFreshBonusSnapshot(changed,context),undefined,mutate.toString());
 }
 assert.throws(()=>assertExactFreshBonusSnapshot(snapshot,context,'f'.repeat(64)));
});
test('fresh bonus acceptance checks full fee scores for all three frozen ancestors',()=>{
 const{context,snapshot}=snapshotFixture();
 const changed=structuredClone(snapshot);changed.rankings.referrals[0].scoreUsdMicros='1200';
 const{hash,...body}=changed;changed.hash=bonusHash(body);
 assert.throws(()=>assertExactFreshBonusSnapshot(changed,context));
});

test('full fee review includes genuine other-mint app receipts without filtering',()=>{
 const{context,snapshot}=snapshotFixture({otherMint:true});
 assertExactFreshBonusSnapshot(snapshot,context);
 assert.deepEqual(snapshot.rankings.referrals.map(row=>row.scoreUsdMicros),['300000','300000','300000']);
 const changed=structuredClone(snapshot);changed.evidence.referralTrades=changed.evidence.referralTrades.slice(0,1);
 const{hash,...body}=changed;changed.hash=bonusHash(body);assert.throws(()=>assertExactFreshBonusSnapshot(changed,context));
});

test('Devnet review includes genuine other-mint USDC fee receipts when the snapshot omits cluster',()=>{
 const{context,snapshot}=snapshotFixture({otherMint:true,usdc:true});assert.equal(snapshot.cluster,undefined);
 assertExactFreshBonusSnapshot(snapshot,context);assert.deepEqual(snapshot.rankings.referrals.map(row=>row.scoreUsdMicros),['1200000','1200000','1200000']);
 const changed={...snapshot,cluster:'mainnet-beta'};const{hash,...body}=changed;changed.hash=bonusHash(body);assert.throws(()=>assertExactFreshBonusSnapshot(changed,context));
});
test('QA bonus apply cannot start without the explicit reviewed hash',async()=>{
 await assert.rejects(applyReviewedFreshQaBonus({}),/exact reviewed snapshot hash/);
});

test('CLI preview reads the production repository in a database read-only transaction without migrations',async()=>{
 const sql=[];let released=0;
 const pool={connect:async()=>({query:async text=>{sql.push(text);return{rows:text.includes('state_meta')?[{version:4}]:[]};},release:()=>released++}),end:async()=>{}};
 const store=createFreshQaBonusReadOnlyStore(pool);const state=await store.read();
 assert.equal(state.version,4);assert.equal(sql[0],'BEGIN ISOLATION LEVEL REPEATABLE READ READ ONLY');assert.equal(sql.at(-1),'COMMIT');
 assert(sql.every(text=>/^(SELECT |BEGIN |COMMIT$)/.test(text)));assert.equal(released,1);
 await assert.rejects(store.update(()=>{}),/read-only/i);
});
