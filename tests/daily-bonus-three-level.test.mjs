import test from 'node:test';
import assert from 'node:assert/strict';
import {Keypair,PublicKey} from '@solana/web3.js';
import {buildDailyBonusSnapshot} from '../server/daily-bonus.mjs';
import {verifyBonusSnapshotRevision} from '../server/daily-bonus-reconciliation.mjs';
import * as referralReaders from '../server/daily-bonus-referrals.mjs';
import {NATIVE_MINT} from '@solana/spl-token';
import {BONUS_USD_FEEDS} from '../server/daily-bonus-helius-price.mjs';
import {scoreBonusQuoteUsd} from '../server/daily-bonus-usd-score.mjs';
import {createDailyBonusService} from '../server/daily-bonus-service.mjs';
import {createLiveUsdBonusReader} from '../server/daily-bonus-live.mjs';
import {finalizedBonusSettlementSources} from '../server/daily-bonus-settlements.mjs';
import * as usdReaders from '../server/daily-bonus-usd-index.mjs';
import {deriveAgencyPolicyV3} from '../mint-router-v3-token.js';

const key=()=>Keypair.generate().publicKey.toBase58();
const creator=key(),mint=key(),a=key(),b=key(),c=key(),day='2026-12-01',at=Date.parse(day+'T01:00:00Z')/1000;
const source={signature:'creator-fee',settlementSignature:'settled',mint,creator,referrer:a,
  referralUpline:[a,b,c],blockTime:at,settlementBlockTime:at,finalized:true,
  amountLamports:'1000000',communityLamports:'40000',dailyBonusVersion:1};
const args={day,now:at+86400,collections:[source],trades:[],coverage:[{mint,complete:true}]};
const rule='three-level-full-fees-v1';
test('new referral rule scores full fees at every frozen level without changing bonus funding',()=>{
  const next=buildDailyBonusSnapshot({...args,referralScoring:rule});
  assert.equal(next.policy.referralScoring,rule);
  assert.deepEqual(next.rankings.referrals.map(row=>row.wallet).sort(),[a,b,c].sort());
  assert(next.rankings.referrals.every(row=>row.scoreLamports==='1000000'));
  assert.equal(next.sources[0].amountLamports,'40000');
  verifyBonusSnapshotRevision({snapshot:next});
});
test('legacy snapshots remain byte-for-byte direct-only when new attribution is present',()=>{
  const old=buildDailyBonusSnapshot(args),bytes=JSON.stringify(old);
  assert.equal(old.policy.referralScoring,undefined);
  assert.deepEqual(old.rankings.referrals.map(row=>row.wallet),[a]);
  assert.equal(JSON.stringify(buildDailyBonusSnapshot({...args,referralScoring:undefined})),bytes);
  verifyBonusSnapshotRevision({snapshot:old});
});
test('three-level score rejects duplicate, self, cyclic or unfrozen attribution',()=>{
  for(const referralUpline of [[a,a,c],[a,creator,c],[a,b,a],undefined,[a,b,c,key()]])
    assert.throws(()=>buildDailyBonusSnapshot({...args,referralScoring:rule,collections:[{...source,referralUpline}]}),/referr|upline/i);
});
test('app fee receipts score referrals once but never create a second funding source',()=>{
  const receipt={signature:'app-fee',quoteId:'q1',mint,trader:creator,blockTime:at,finalized:true,
    referralUpline:[b,c],feeRaw:'2000000',amountLamports:'2000000'};
  const result=buildDailyBonusSnapshot({...args,referralScoring:rule,referralTrades:[receipt,receipt]});
  const score=Object.fromEntries(result.rankings.referrals.map(row=>[row.wallet,row.scoreLamports]));
  assert.equal(score[b],'3000000');assert.equal(score[c],'3000000');assert.equal(score[a],'1000000');
  assert.equal(result.sources.length,1);assert.equal(result.evidence.referralTrades.length,1);
  assert.equal(result.evidence.referralTradesVersion,1);
  verifyBonusSnapshotRevision({snapshot:result});
  assert.throws(()=>buildDailyBonusSnapshot({...args,referralScoring:rule,referralTrades:[{...receipt,blockTime:at+86400}]}),/window|day/i);
  assert.throws(()=>buildDailyBonusSnapshot({...args,referralScoring:rule,referralTrades:[receipt,{...receipt,quoteId:'q2'}]}),/conflict/i);
  assert.throws(()=>buildDailyBonusSnapshot({...args,referralScoring:rule,referralTrades:[{...receipt,feeRaw:'1'}]}),/full fee/i);
});
test('app fee evidence reader verifies exact frozen receipt and blocks known unresolved attempts only for new rules',async()=>{
  assert.equal(typeof referralReaders.readBonusReferralTrades,'function');
  const quote={id:'q',cluster:'devnet',mint,trader:creator,upline:[a,b,c],feeRaw:'1000000',quoteMint:NATIVE_MINT.toBase58(),quoteDecimals:9,
    createdAt:new Date(at*1000).toISOString(),expiresAt:new Date((at+30)*1000).toISOString()};
  const receipt={quote,signature:'sig',finalized:true,blockTime:at};let reads=0;
  const input={state:{appTradeReferralQuotes:{q:quote},appTradeReferralReceipts:{q:receipt}},cluster:'devnet',window:{start:at-1,end:at+1},
    mints:new Set([mint]),referralScoring:rule,assertCoverage:()=>({complete:true}),verifyReceipt:async value=>{reads++;assert.equal(value.quote,quote);
      return {...quote,finalized:true,signature:'sig',blockTime:at};}};
  const result=await referralReaders.readBonusReferralTrades(input);
  assert.equal(reads,1);assert.deepEqual(result.referralTrades[0].referralUpline,[a,b,c]);
  assert.equal(result.referralTrades[0].amountLamports,'1000000');
  receipt.finalized=false;
  assert.equal((await referralReaders.readBonusReferralTrades(input)).complete,false);
  assert.deepEqual(await referralReaders.readBonusReferralTrades({...input,referralScoring:undefined}),{});
  receipt.finalized=true;
  await assert.rejects(referralReaders.readBonusReferralTrades({...input,verifyReceipt:async()=>null}),/proof|verif/i);
  await assert.rejects(referralReaders.readBonusReferralTrades({...input,verifyReceipt:async()=>({...quote,finalized:true,signature:'sig',blockTime:at,quoteMint:'4zMMC9srt5Ri5X14GAgXhaHii3GnPAEERYPJgZJDncDU',quoteDecimals:6})}),/USD|SOL|asset/i);
});
const appQuote=(id,createdAt=at,upline=[a])=>({id,cluster:'devnet',mint,trader:creator,upline,feeRaw:'1000000',
  quoteMint:NATIVE_MINT.toBase58(),quoteDecimals:9,createdAt:new Date(createdAt*1000).toISOString(),expiresAt:new Date((createdAt+30)*1000).toISOString()});
const receiptInput=(quotes,extra={})=>({state:{appTradeReferralQuotes:Object.fromEntries(quotes.map(quote=>[quote.id,quote])),
  appTradeReferralReceipts:Object.fromEntries(quotes.map(quote=>[quote.id,{quote,signature:'sig-'+quote.id,finalized:true,blockTime:at-86400}]))},
  cluster:'devnet',referralScoring:rule,window:{start:at-1,end:at+1},assertCoverage:()=>({complete:true}),...extra});
test('app receipt reader bounds archival RPC by immutable quote interval rather than mutable receipt blockTime',async()=>{
  const old=appQuote('old',at-86400),current=appQuote('current');let reads=0;
  const input=receiptInput([old,current],{verifyReceipt:async({quote,signature})=>{
    reads++;assert.equal(quote.id,'current','Old quotes must not require archival RPC.');return {...quote,signature,finalized:true,blockTime:at};}});
  input.state.appTradeReferralReceipts.old.blockTime=at;
  const result=await referralReaders.readBonusReferralTrades(input);
  assert.equal(reads,1);assert.equal(result.referralTrades.length,1);
  assert.equal(result.referralTrades[0].quoteId,'current');
  input.state.appTradeReferralQuotes.current={...current,feeRaw:'7'};
  await assert.rejects(referralReaders.readBonusReferralTrades(input),/quote.*identity|immutable|frozen/i);
});
test('quote candidate bounds include midnight skew and exact expiry while excluding next-window candidates',async()=>{
  const midnight=Date.parse('2026-12-02T00:00:00Z')/1000;
  const skew=appQuote('skew',midnight),next=appQuote('next',midnight+1),expired=appQuote('expired',midnight-172800);
  let reads=0;
  const input=receiptInput([skew,next,expired],{window:{start:midnight-86400,end:midnight},verifyReceipt:async({quote,signature})=>{
    reads++;assert.equal(quote.id,'skew');return {...quote,signature,finalized:true,blockTime:midnight-1};}});
  assert.equal((await referralReaders.readBonusReferralTrades(input)).referralTrades.length,1);assert.equal(reads,1);
  const boundary=appQuote('boundary',at-30);
  const result=await referralReaders.readBonusReferralTrades(receiptInput([boundary],{window:{start:at,end:at+1},
    verifyReceipt:async({quote,signature})=>({...quote,signature,finalized:true,blockTime:at})}));
  assert.equal(result.referralTrades.length,1);
  const malformed={...skew,expiresAt:'invalid'};
  await assert.rejects(referralReaders.readBonusReferralTrades(receiptInput([malformed],{verifyReceipt:async()=>{throw Error('must not RPC');}})),/quote.*(time|bound|interval)/i);
});
test('no-ancestor unsupported app fee cannot affect referral ranks and needs no proof or price scoring',async()=>{
  const quote={...appQuote('no-ancestor',at,[]),quoteMint:key(),quoteDecimals:6};let coverage=0;
  const result=await referralReaders.readBonusReferralTrades(receiptInput([quote],{assertCoverage:()=>{coverage++;return {complete:true};},
    verifyReceipt:async()=>{throw Error('No eligible ancestor requires no RPC.');},score:async()=>{throw Error('No eligible ancestor requires no price.');}}));
  assert.equal(coverage,1);assert.deepEqual(result.referralTrades,[]);
});
test('an eligible referral fee in an unpriced asset visibly blocks rather than silently dropping its score',async()=>{
  const quote={...appQuote('unpriced'),quoteMint:key(),quoteDecimals:6};
  await assert.rejects(referralReaders.readBonusReferralTrades(receiptInput([quote],{
    verifyReceipt:async({quote,signature})=>({...quote,signature,finalized:true,blockTime:at}),
    score:async()=>{throw Error('must reject unsupported asset first');}})),/blocked.*historical USD price/i);
});
const price=({asset,beforeTime})=>({...BONUS_USD_FEEDS[asset],feedAccount:BONUS_USD_FEEDS[asset].account,
  feedId:BONUS_USD_FEEDS[asset].id,source:'helius-finalized-pyth-mainnet-v1',blockTime:beforeTime-1,
  publishTime:beforeTime-1,exponent:-6,price:asset==='SOL'?'100000000':'1000000'});
const usd=(quoteMint,amountRaw,time=at)=>scoreBonusQuoteUsd({quoteMint,amountRaw,at:time,cluster:'devnet',readPrice:async input=>price(input)});
test('mixed SOL and USDC app full fees sum by USD at mixed levels with exact frozen price evidence',async()=>{
  const external=key();
  const creatorFee={...source,...await usd(NATIVE_MINT,'1000000000')};
  const sol={signature:'sol',quoteId:'sol',mint,trader:creator,referralUpline:[b,a],blockTime:at,finalized:true,feeRaw:'2000000000',...await usd(NATIVE_MINT,'2000000000')};
  const usdc={signature:'usdc',quoteId:'usdc',mint:external,trader:creator,referralUpline:[c,b,a],blockTime:at,finalized:true,
    feeRaw:'300000000',...await usd('4zMMC9srt5Ri5X14GAgXhaHii3GnPAEERYPJgZJDncDU','300000000')};
  const input={...args,collections:[creatorFee],referralTrades:[sol,usdc],referralScoring:rule,scoringBasis:'common-usd-v2',
    referralTradeCoverage:[{mint:external,complete:true,scope:'app-fee-quote-receipts'}]};
  const snapshot=buildDailyBonusSnapshot(input);
  const scores=Object.fromEntries(snapshot.rankings.referrals.map(row=>[row.wallet,row.scoreUsdMicros]));
  assert.deepEqual(scores,{[a]:'600000000',[b]:'600000000',[c]:'400000000'});
  assert.equal(snapshot.sources.length,1);verifyBonusSnapshotRevision({snapshot});
  assert.throws(()=>buildDailyBonusSnapshot({...input,referralTrades:[{...sol,priceEvidence:null}]}),/price/i);
  assert.throws(()=>buildDailyBonusSnapshot({...input,referralTradeCoverage:[]}),/coverage/i);
});
test('new service captures default three-level rule and retains exact old snapshot bytes on replay',async()=>{
  const ledger={};let requested;
  const service=createDailyBonusService({cluster:'devnet',programId:mint,connection:{},authority:Keypair.generate(),now:()=>at+86400,
    store:{read:async()=>({})},rewardStore:{read:async()=>structuredClone(ledger),transaction:async fn=>fn(ledger)},
    chainFactory:()=>({readiness:async()=>({constrainedPayouts:true})}),readEvidence:async input=>{requested=input.referralScoring;return {...args};}});
  const captured=await service.capture(day);
  assert.equal(requested,rule);assert.equal(captured.snapshot.policy.referralScoring,rule);
  const old=buildDailyBonusSnapshot({...args,eligibilityBasis:'settlement-time-v1'});
  ledger.dailyBonusSnapshots[day]={snapshot:old,status:'paid',payouts:{}};
  const bytes=JSON.stringify(old);
  assert.equal(JSON.stringify((await service.capture(day)).snapshot),bytes);assert.equal(requested,undefined);
});
test('settlement proof cache separates legacy rows from three-level frozen attribution',async()=>{
  const claimId='ab'.repeat(32),reference={mint,signature:'settled',amountLamports:'1000000',claimId,blockTime:at,slot:20};
  const recorded={signature:'creator-fee',mint,scope:'per-mint-v3',cluster:'devnet',programId:mint,status:'collected',onchainVerified:true,
    attribution:'mint-verified',collectedLamports:'1000000',claimId};
  const settled={mint,status:'finalized',collectionSignature:'creator-fee',settlementSignature:'settled',referralUpline:[a,b,c]};
  const state={collections:{'creator-fee':recorded},v3Settlements:{'creator-fee':settled}};
  const job={settlements:{settled:reference},verifiedCollections:{}};let reads=0;
  const input={job,state,programId:mint,byMint:new Map([[mint,{creatorWallet:creator,pumpFeeRoute:{initialAuthority:creator},
    feeDistribution:{fixedFunded:{communityRewards:{dailyBonus:{version:1}}}}}]]),remainingReads:10,
    connection:{getTransaction:async()=>({meta:{err:null},blockTime:at-1,slot:19,transaction:{signatures:['creator-fee']}})},
    verifyCollection:async()=>({expectedLamports:'1000000',claimId:Buffer.from(claimId,'hex')}),loadSettlement:async()=>{reads++;
      return {...reference,claimId,expectedLamports:'1000000',categoryLamports:['0','0','0','0','0','40000']};}};
  const legacy=(await finalizedBonusSettlementSources(input)).collections;
  assert.equal(legacy[0].referralUpline,undefined);
  const next=await finalizedBonusSettlementSources({...input,referralScoring:rule});
  assert.deepEqual(next.collections[0].referralUpline,[a,b,c]);assert.equal(reads,2);
  assert.deepEqual((await finalizedBonusSettlementSources(input)).collections,legacy);assert.equal(reads,3);
  settled.referralUpline=[a,b,a];
  await assert.rejects(finalizedBonusSettlementSources({...input,referralScoring:rule}),/cycle|duplicate/i);
});
test('provisional common USD referrals use full creator and app fees for every frozen level',async()=>{
  const sol={...source,...await usd(NATIVE_MINT,'1000000000')};
  const receipt={signature:'live-app',quoteId:'live-q',mint,trader:creator,blockTime:at,finalized:true,
    referralUpline:[b,c],feeRaw:'2000000000',...await usd(NATIVE_MINT,'2000000000')};
  const live=createLiveUsdBonusReader({connection:{},programId:mint,cluster:'devnet',referralScoring:rule,
    schedule:{periodSeconds:86400},now:()=>at+100,readEvidence:async input=>{
      assert.equal(input.referralScoring,rule);return {complete:true,collections:[sol],trades:[],referralTrades:[receipt],coverage:args.coverage};}});
  const app={launches:{[mint]:{mint,cluster:'devnet',creatorWallet:creator,createdTimestamp:at-50,onchainVerified:true,
    pumpFeeRoute:{scope:'per-mint-v3',verified:true,programId:mint}}}};
  const start=Date.parse(day+'T00:00:00Z')/1000;
  live(app,start,start+86400);await new Promise(setImmediate);
  const ranked=live(app,start,start+86400);assert.equal(ranked.status,'observed',ranked.reason);
  const rows=ranked.referrals;
  assert.equal(rows.find(row=>row.wallet===b).scoreUsdMicros,'300000000');
  assert.equal(rows.find(row=>row.wallet===c).scoreUsdMicros,'300000000');
  assert.equal(rows.find(row=>row.wallet===a).scoreUsdMicros,'100000000');
});
test('paired automation verifies and freezes recipients one, two and three while historical readers stay direct-only',async()=>{
  assert.equal(typeof usdReaders.readPairedBonusReferrals,'function');
  const policy=deriveAgencyPolicyV3(mint,mint),ops=key();
  const data=Buffer.alloc(233);Buffer.from('668959b59cb1e7ba','hex').copy(data);
  [mint,creator,policy,ops,a,b,c].forEach((value,index)=>new PublicKey(value).toBuffer().copy(data,8+index*32));
  const [,bump]=PublicKey.findProgramAddressSync([Buffer.from('mint-automation-v3'),new PublicKey(mint).toBuffer()],new PublicKey(mint));data[232]=bump;
  const input={connection:{getAccountInfo:async()=>({owner:new PublicKey(mint),data})},programId:mint,launch:{mint,creatorWallet:creator}};
  assert.deepEqual(await usdReaders.readPairedBonusReferrals(input),{referrer:a});
  assert.deepEqual(await usdReaders.readPairedBonusReferrals({...input,referralScoring:rule}),{referrer:a,referralUpline:[a,b,c]});
  new PublicKey(a).toBuffer().copy(data,104+3*32);
  await assert.rejects(usdReaders.readPairedBonusReferrals({...input,referralScoring:rule}),/cycle|duplicate/i);
});
