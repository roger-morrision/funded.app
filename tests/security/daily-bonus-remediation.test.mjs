import test from 'node:test';
import assert from 'node:assert/strict';
import {Keypair,PublicKey} from '@solana/web3.js';
import {bondingCurvePda} from '@pump-fun/pump-sdk';
import {dailyBonusWork} from '../../server/daily-bonus-queue.mjs';
import {createDailyBonusService} from '../../server/daily-bonus-service.mjs';
import {buildDailyBonusSnapshot} from '../../server/daily-bonus.mjs';
import {createLiveUsdBonusReader,rankLiveBonus} from '../../server/daily-bonus-live.mjs';
import {bonusWindow,latestBonusDay} from '../../server/daily-bonus-schedule.mjs';
import {bonusDashboardHistory} from '../../server/daily-bonus-dashboard.mjs';
import {BONUS_USD_FEEDS} from '../../server/daily-bonus-helius-price.mjs';
import {NATIVE_MINT} from '@solana/spl-token';
import {createDailyBonusUsdEvidenceIndex} from '../../server/daily-bonus-usd-index.mjs';
import {SOLANA_GENESIS} from '../../solana-network.js';
import {scanPairedBonusSettlements} from '../../server/daily-bonus-paired-scan.mjs';
import bs58 from 'bs58';
import {abortableBonusReads} from '../../server/daily-bonus-read-scope.mjs';

const now=Date.parse('2026-12-02T12:00:00Z')/1000;
const qaDay='qa5m:2026-11-30T17:00:00Z@b6718b24253c';
const mint=Keypair.generate().publicKey.toBase58();
const creator=Keypair.generate().publicKey.toBase58();
const app={launches:{[mint]:{mint,cluster:'devnet',onchainVerified:true,
  pumpFeeRoute:{scope:'per-mint-v3',programId:mint,verified:true},
  createdTimestamp:Date.parse('2026-11-30T17:00:01Z')/1000,
  feeDistribution:{fixedFunded:{communityRewards:{dailyBonus:{version:1}}}}}}};
const source={signature:'collected-once',settlementSignature:'settled-once',mint,creator,
  blockTime:Date.parse('2026-11-30T17:00:02Z')/1000,amountLamports:'1000',communityLamports:'100',
  dailyBonusVersion:1,finalized:true};
const snapshot=day=>buildDailyBonusSnapshot({day,now,collections:[source],trades:[],coverage:[{mint,complete:true}]});

test('daily worker does not retry historical QA snapshots after daily schedule resumes',()=>{
  const ledger={dailyBonusSnapshots:{[qaDay]:{snapshot:snapshot(qaDay),status:'snapshotted',payouts:{}}}};
  assert.deepEqual(dailyBonusWork({app,ledger,now}).pending,[]);
});

test('conflicting bonus assignment requires reconciliation before funding or chain work and retains paid ownership',async()=>{
  const paid=snapshot('2026-11-30'),stale=snapshot(qaDay);
  const ledger={dailyBonusAssignments:{[source.signature]:paid.hash},dailyBonusSnapshots:{
    '2026-11-30':{snapshot:paid,status:'snapshotted',payouts:{[source.signature]:{status:'paid'}}},
    [qaDay]:{snapshot:stale,status:'snapshotted',payouts:{}}}};
  const original=structuredClone(ledger.dailyBonusSnapshots['2026-11-30']);
  let appReads=0;
  const service=createDailyBonusService({cluster:'devnet',programId:mint,
    authority:Keypair.generate(),now:()=>now,payoutEnabled:true,
    store:{async read(){appReads++;return app;}},
    rewardStore:{async read(){return structuredClone(ledger);},async transaction(fn){return fn(ledger);}},
    chainFactory:()=>({readiness:async()=>({constrainedPayouts:true})}),connection:{}});
  await assert.rejects(service.execute(qaDay),/already assigned/);
  assert.equal(ledger.dailyBonusSnapshots[qaDay].status,'reconciliation-required');
  assert.equal(ledger.dailyBonusAssignments[source.signature],paid.hash);
  assert.deepEqual(ledger.dailyBonusSnapshots['2026-11-30'],original);
  assert.deepEqual(ledger.dailyBonusSnapshots[qaDay].snapshot,stale);
  assert.equal(appReads,0);
  await assert.rejects(service.execute(qaDay),/already assigned/);
});

test('common USD live rankings wait for complete conversion and price evidence then show verified provisional ranks',async()=>{
  let at=now,complete=false,invalidPrice=false;
  const pairedMint=Keypair.generate().publicKey.toBase58(),pairedCreator=Keypair.generate().publicKey.toBase58();
  const mixedApp={launches:{...app.launches,[pairedMint]:{...app.launches[mint],mint:pairedMint}}};
  const priceEvidence={...BONUS_USD_FEEDS.SOL,feedAccount:BONUS_USD_FEEDS.SOL.account,
    feedId:BONUS_USD_FEEDS.SOL.id,source:'helius-finalized-pyth-mainnet-v1',blockTime:now-2,
    publishTime:now-2,exponent:-6,price:'100000000'};
  const scored={...source,blockTime:now-1,settlementBlockTime:now-1,amountRaw:'1000000000',
    quoteMint:NATIVE_MINT.toBase58(),quoteAsset:'SOL',quoteDecimals:9,scoreUsdMicros:'100000000',priceEvidence};
  const usdc={...scored,signature:'paired-source',mint:pairedMint,creator:pairedCreator,wallet:pairedCreator,
    amountRaw:'200000000',quoteMint:'4zMMC9srt5Ri5X14GAgXhaHii3GnPAEERYPJgZJDncDU',
    quoteAsset:'USDC',quoteDecimals:6,scoreUsdMicros:'200000000',
    priceEvidence:{...priceEvidence,feedAccount:BONUS_USD_FEEDS.USDC.account,feedId:BONUS_USD_FEEDS.USDC.id,price:'1000000'}};
  const read=createLiveUsdBonusReader({now:()=>at,cluster:'devnet',programId:mint,connection:{},
    schedule:{periodSeconds:86400},readEvidence:async input=>{
      assert.equal(input.provisional,true);
      assert.ok(input.window.end<=at);
      if(!complete)return {complete:false,reason:'Waiting for exact paired-token Daily bonus conversion into SOL.',progress:{routes:60,completedRoutes:8}};
      return {complete:true,collections:[scored,{...usdc,...(invalidPrice?{priceEvidence:{}}:{})}],
        trades:[{...scored,wallet:creator,logIndex:0},{...usdc,logIndex:0}],
        coverage:[{mint,complete:true},{mint:pairedMint,complete:true}]};
    }});
  assert.equal(read(mixedApp,now-43200,now+43200).traders,null);
  await new Promise(setImmediate);
  assert.equal(read(mixedApp,now-43200,now+43200).status,'indexing');
  assert.deepEqual(read(mixedApp,now-43200,now+43200).progress,{routes:60,completedRoutes:8});
  complete=true;at+=16;
  read(mixedApp,now-43200,now+43200);await new Promise(setImmediate);
  const ranked=read(mixedApp,now-43200,now+43200);
  assert.equal(ranked.status,'observed');
  assert.equal(ranked.traders[0].scoreUsdMicros,'200000000');
  assert.equal(ranked.traders[0].wallet,pairedCreator);
  assert.equal(ranked.creators[0].wallet,pairedCreator);
  assert.equal(ranked.indexedMints,2);
  // Fresh evidence failure withdraws prior ranks; stale complete data cannot
  // conceal a missing price or an incompletely converted paired source.
  invalidPrice=true;at+=31;
  read(mixedApp,now-43200,now+43200);await new Promise(setImmediate);
  assert.equal(read(mixedApp,now-43200,now+43200).traders,null);
  assert.match(read(mixedApp,now-43200,now+43200).reason,/historical price/);
});

test('provisional USD indexing never writes completed-day checkpoints and requires a finalized bounded slice',async()=>{
  let persistentReads=0,persistentWrites=0,finalizedTime=now-1;
  const rewardStore={async read(){persistentReads++;return {};},async transaction(){persistentWrites++;throw new Error('durable write');}};
  const connection={getGenesisHash:async()=>SOLANA_GENESIS.devnet,getSlot:async()=>100,
    getBlockTime:async()=>finalizedTime};
  const read=createDailyBonusUsdEvidenceIndex({rewardStore,store:{},readPrice:async()=>{throw new Error('unexpected price read');}});
  const input={connection,state:{launches:{}},programId:mint,cluster:'devnet',day:'2026-12-02',now,
    eligibilityBasis:'settlement-time-v1',provisional:true,window:{start:now-43200,end:now}};
  assert.equal((await read(input)).complete,false);
  finalizedTime=now;
  assert.equal((await read(input)).complete,true);
  assert.equal(persistentReads,0);assert.equal(persistentWrites,0);
  await assert.rejects(read({...input,window:{...input.window,end:now+1}}),/bounded current window/);
  await assert.rejects(read({...input,provisional:false}),/completed UTC day/);
});

test('live USD rollover replaces a stalled generation and ignores its late evidence',async()=>{
  let at=now,calls=0,finishOld;
  const old=new Promise(resolve=>{finishOld=resolve;});
  const read=createLiveUsdBonusReader({now:()=>at,cluster:'devnet',programId:mint,connection:{},
    schedule:{periodSeconds:86400},readEvidence:async()=>{calls++;return calls===1?old:
      {complete:true,collections:[],trades:[],coverage:[{mint,complete:true}]};}});
  read(app,now-43200,now+43200);await new Promise(setImmediate);
  at+=86400;
  read(app,now+43200,now+129600);await new Promise(setImmediate);
  assert.equal(calls,2);
  assert.equal(read(app,now+43200,now+129600).status,'observed');
  finishOld({complete:false,reason:'Obsolete failure'});await new Promise(setImmediate);
  assert.equal(read(app,now+43200,now+129600).status,'observed');
});

const tiedThird = 'AKnL4NNf3DGWZJS6cPknBuEGnVsV4A4m5tgebLHaRSZ9';
const tiedFourth = 'AaQxEDVjPVNjzotZc83KYPb5TvputcNdQuSBm4KdWwDg';
const rankedWallets = ['9hSR6S7WPtxmTojgo6GG3k4yDPecgJY292j7xrsUGWBu',
  'GyGKxMyg1p9SsHfm15MkNUu1u9TN2JtTspcdmrtGUdse', tiedThird, tiedFourth];

test('provisional SOL ties fill the last winning rank in canonical address order',()=>{
  const ranks = rankLiveBonus([[tiedFourth,'40'], [tiedThird,'40'], [rankedWallets[1],'60'], [rankedWallets[0],'80']]);
  assert.deepEqual(ranks.map(row=>row.wallet), rankedWallets);
  assert.equal(ranks[2].provisionalWinner, true);
  assert.equal(ranks[3].provisionalWinner, false);
});

test('provisional common USD ties agree with the immutable UTC snapshot winners',async()=>{
  const start = now - 43200, end = start + 86400, blockTime = now - 1;
  const priceEvidence={...BONUS_USD_FEEDS.SOL,feedAccount:BONUS_USD_FEEDS.SOL.account,
    feedId:BONUS_USD_FEEDS.SOL.id,source:'helius-finalized-pyth-mainnet-v1',blockTime:blockTime-1,
    publishTime:blockTime-1,exponent:-6,price:'100000000'};
  const trades = rankedWallets.map((wallet,index)=>({mint,wallet,blockTime,finalized:true,signature:`trade-${index}`,logIndex:0,
    quoteMint:String(NATIVE_MINT),quoteAsset:'SOL',quoteDecimals:9,priceEvidence,
    amountRaw:['3000000000','2000000000','1000000000','1000000000'][index],
    scoreUsdMicros:['300000000','200000000','100000000','100000000'][index]})).reverse();
  const evidence = {collections:[], trades, coverage:[{mint,complete:true}]};
  const read = createLiveUsdBonusReader({connection:{},programId:mint,cluster:'devnet',schedule:{periodSeconds:86400},now:()=>now,
    readEvidence:async()=>evidence});
  read(app,start,end);
  await new Promise(setImmediate);
  const live = read(app,start,end);
  const frozen = buildDailyBonusSnapshot({...evidence,day:'2026-12-02',now:end,programId:mint,scoringBasis:'common-usd-v2'});
  assert.deepEqual(frozen.rankings.traders.map(row=>row.wallet), rankedWallets.slice(0,3));
  assert.equal(live.status, 'observed');
  assert.deepEqual(live.traders.filter(row=>row.provisionalWinner).map(row=>row.wallet), rankedWallets.slice(0,3));
});

test('the Daily dashboard keeps its UTC day and next cutoff aligned across a delayed read',async()=>{
  const midnight = Date.parse('2026-12-03T00:00:00Z') / 1000;
  let at = midnight - 1;
  const appRead = Promise.withResolvers();
  const service = createDailyBonusService({cluster:'devnet',programId:mint,connection:{},now:()=>at,
    chainFactory:()=>({}),store:{read:()=>appRead.promise},rewardStore:{read:async()=>({})},
    scoringBasis:'common-usd-v2',readUsdEvidence:async()=>({collections:[],trades:[],coverage:[]})});
  const dashboard = service.dashboard();
  at = midnight;
  appRead.resolve({launches:{}});
  const result = await dashboard;
  assert.equal(result.serverTime, '2026-12-03T00:00:00.000Z');
  assert.equal(result.today.day, '2026-12-03T00:00:00.000Z');
  assert.equal(result.nextCutoffAt, '2026-12-04T00:00:00.000Z');
});

test('ordinary Daily cutoff includes the exact opening and excludes the next UTC midnight',()=>{
  const start = Date.parse('2026-11-30T00:00:00Z') / 1000, end = start + 86400;
  const settlement = {...source,blockTime:start-1,settlementBlockTime:start};
  const input = {day:'2026-11-30',now:end,eligibilityBasis:'settlement-time-v1',collections:[settlement],trades:[],coverage:[{mint,complete:true}]};
  assert.equal(latestBonusDay(end-1), '2026-11-29');
  assert.equal(latestBonusDay(end), '2026-11-30');
  assert.throws(()=>bonusWindow(input.day,end-1), /completed UTC day/);
  assert.deepEqual(bonusWindow(input.day,end), {day:input.day,start,end});
  assert.equal(buildDailyBonusSnapshot(input).rankings.creators[0].wallet, creator);
  assert.throws(()=>buildDailyBonusSnapshot({...input,collections:[{...settlement,settlementBlockTime:end}]}), /does not belong/);
});

test('Daily history attributes verified net once beyond the latest 30 snapshots and exposes missing receipts',()=>{
  const first = Date.parse('2026-10-01T00:00:00Z') / 1000;
  const ledger = {dailyBonusSnapshots:{}};
  for (let index=0;index<32;index++) {
    const start=first+index*86400, day=new Date(start*1000).toISOString().slice(0,10);
    const collection={...source,signature:`collection-${index}`,settlementSignature:`settlement-${index}`,
      blockTime:start,settlementBlockTime:start,communityLamports:'600'};
    const frozen=buildDailyBonusSnapshot({day,now,collections:[collection],eligibilityBasis:'settlement-time-v1',
      trades:[{mint,wallet:creator,blockTime:start,finalized:true,signature:`trade-${index}`,logIndex:0,amountLamports:'7'}],
      coverage:[{mint,complete:true}]});
    const payment=(index===0||index===31)?{signature:bs58.encode(new Uint8Array(64).fill(index+1)),
      amount:'200',finalized:true,balanceDeltaVerified:true,...(index===0?{amountReceived:'190'}:{})}:null;
    const payouts=payment?{[collection.signature]:{payments:{[creator]:payment}}}:{};
    ledger.dailyBonusSnapshots[day]={snapshot:frozen,payouts};
  }
  const newest = bonusDashboardHistory(ledger,{pageSize:1});
  assert.equal(newest.snapshots,32);
  assert.equal(newest.totalPayments,2);
  assert.equal(newest.unavailableReceipts,1);
  assert.equal(newest.history.rows[0].receivedLamports,null);
  assert.deepEqual(newest.leaders.creators,[{wallet:creator,receivedLamports:'95',payments:1}]);
  assert.deepEqual(newest.leaders.traders,[{wallet:creator,receivedLamports:'95',payments:1}]);
  assert.deepEqual(newest.leaders.referrals,[]);
  const oldest = bonusDashboardHistory(ledger,{page:2,pageSize:1});
  assert.equal(oldest.history.rows[0].day,'2026-10-01');
  assert.deepEqual(oldest.history.rows[0].categoryLamports,{creators:'95',referrals:'0',traders:'95'});
});

test('paired trading evidence with no settled fee source does not require an unrelated frozen fee referrer',async()=>{
  // Independent Anchor BondingCurve fixture: five u64 reserves, completion
  // byte, creator, two mode bytes, then quoteMint. Remaining fields are zero.
  const data=Buffer.alloc(166);Buffer.from([23,183,248,55,96,216,172,96]).copy(data);
  new PublicKey(creator).toBuffer().copy(data,49);
  new PublicKey('4zMMC9srt5Ri5X14GAgXhaHii3GnPAEERYPJgZJDncDU').toBuffer().copy(data,83);
  const curve=bondingCurvePda(new PublicKey(mint)).toBase58();
  const state={launches:{[mint]:{...app.launches[mint],creatorWallet:creator}}};
  const store={async read(){return structuredClone(state);},async update(fn){return fn(state);}};
  const ledger={};const rewardStore={async read(){return structuredClone(ledger);},async transaction(fn){return fn(ledger);}};
  const connection={getGenesisHash:async()=>SOLANA_GENESIS.devnet,getSlot:async()=>100,getBlockTime:async()=>now,
    getSignaturesForAddress:async()=>[],getAccountInfo:async address=>address.toBase58()===curve?{data}:null};
  const read=createDailyBonusUsdEvidenceIndex({rewardStore,store,readPrice:async()=>{throw new Error('No price read needed without events');}});
  const result=await read({connection,state,programId:mint,cluster:'devnet',day:'2026-12-01',now,
    eligibilityBasis:'settlement-time-v1'});
  assert.equal(result.complete,true);assert.deepEqual(result.collections,[]);assert.deepEqual(result.trades,[]);
  assert.equal(result.coverage[0].mint,mint);
});

test('provisional SOL history advances across bounded ticks without restarting its slice checkpoint',async()=>{
  const keys=Array.from({length:4},()=>Keypair.generate().publicKey.toBase58());
  const curveData=Buffer.alloc(166);Buffer.from([23,183,248,55,96,216,172,96]).copy(curveData);
  new PublicKey(creator).toBuffer().copy(curveData,49);NATIVE_MINT.toBuffer().copy(curveData,83);
  const state={launches:Object.fromEntries(keys.map(m=>[m,{...app.launches[mint],mint:m,creatorWallet:creator}]))};
  const durable={};let pages=0;
  const read=createDailyBonusUsdEvidenceIndex({rewardStore:{async read(){return structuredClone(durable);},async transaction(fn){return fn(durable);}},
    store:{read:async()=>state},readPrice:async()=>{throw new Error('No score events');}});
  const connection={getGenesisHash:async()=>SOLANA_GENESIS.devnet,getSlot:async()=>100,getBlockTime:async()=>now,
    getAccountInfo:async()=>({data:curveData}),getSignaturesForAddress:async()=>{pages++;return [];}};
  const input={connection,state,programId:mint,cluster:'devnet',day:'2026-12-02',now,
    eligibilityBasis:'settlement-time-v1',provisional:true,window:{start:now-43200,end:now}};
  const first=await read(input);
  assert.equal(first.complete,false);assert.equal(pages,8);
  const second=await read(input);
  assert.equal(second.complete,true);assert.equal(pages,12);
  assert.deepEqual(durable,{});
});

test('aborting a late provisional quote read stops all follow-on RPC calls',async()=>{
  const controller=new AbortController();let calls=0,finish;
  const state={launches:{...app.launches,[creator]:{...app.launches[mint],mint:creator}}};
  const read=createDailyBonusUsdEvidenceIndex({rewardStore:{},store:{},readPrice:async()=>{}});
  const pending=read({connection:{getAccountInfo:()=>{calls++;return new Promise(resolve=>{finish=resolve;});}},state,
    programId:mint,cluster:'devnet',day:'2026-12-02',now,eligibilityBasis:'settlement-time-v1',
    provisional:true,window:{start:now-43200,end:now},signal:controller.signal});
  await new Promise(setImmediate);controller.abort(new Error('Stopped live generation'));
  // The already-started provider may not support cancellation; its late result
  // must not trigger a second provider request.
  finish(null);
  await assert.rejects(pending,/Stopped live generation/);
  assert.equal(calls,1);
});

test('a timed-out live USD tick resumes the same slice rather than resetting its checkpoint',async()=>{
  let at=now,calls=0;const ends=[];
  const read=createLiveUsdBonusReader({now:()=>at,cluster:'devnet',programId:mint,connection:{},maxReadMs:5,
    schedule:{periodSeconds:86400},readEvidence:async({window})=>{ends.push(window.end);calls++;
      if(calls===1)return new Promise(()=>{});
      return {complete:true,collections:[],trades:[],coverage:[{mint,complete:true}]};}});
  read(app,now-43200,now+43200);await new Promise(resolve=>setTimeout(resolve,15));
  assert.equal(read(app,now-43200,now+43200).status,'indexing');
  at+=16;read(app,now-43200,now+43200);await new Promise(setImmediate);
  assert.deepEqual(ends,[now,now]);
  assert.equal(read(app,now-43200,now+43200).status,'observed');
});

test('large live USD cohort resumes finalized quote verification before progressing trade routes',async()=>{
  const keys=Array.from({length:10},()=>Keypair.generate().publicKey.toBase58());
  const data=Buffer.alloc(166);Buffer.from([23,183,248,55,96,216,172,96]).copy(data);
  NATIVE_MINT.toBuffer().copy(data,83);
  const state={launches:Object.fromEntries(keys.map(m=>[m,{...app.launches[mint],mint:m,creatorWallet:creator}]))};
  let quotes=0,pages=0;const connection={getAccountInfo:async()=>{quotes++;return {data};},
    getGenesisHash:async()=>SOLANA_GENESIS.devnet,getSlot:async()=>100,getBlockTime:async()=>now,
    getSignaturesForAddress:async()=>{pages++;return [];}};
  const read=createDailyBonusUsdEvidenceIndex({rewardStore:{},store:{},readPrice:async()=>{}});
  const input={connection,state,programId:mint,cluster:'devnet',day:'2026-12-02',now,
    eligibilityBasis:'settlement-time-v1',provisional:true,window:{start:now-43200,end:now}};
  assert.equal((await read(input)).complete,false);assert.equal(quotes,8);assert.equal(pages,0);
  for(let tick=0;tick<3;tick++)assert.equal((await read(input)).complete,false);
  assert.equal((await read(input)).complete,true);
  assert.equal(quotes,10);assert.equal(pages,30);
});

test('paired live trade pagination resumes its verified prefix across bounded ticks',async()=>{
  const data=Buffer.alloc(166);Buffer.from([23,183,248,55,96,216,172,96]).copy(data);
  new PublicKey('4zMMC9srt5Ri5X14GAgXhaHii3GnPAEERYPJgZJDncDU').toBuffer().copy(data,83);
  const curve=bondingCurvePda(new PublicKey(mint)).toBase58();
  const state={launches:{[mint]:{...app.launches[mint],creatorWallet:creator}}};
  let curvePages=0;
  const connection={getAccountInfo:async address=>address.toBase58()===curve?{data}:null,
    getGenesisHash:async()=>SOLANA_GENESIS.devnet,getSlot:async()=>100,getBlockTime:async()=>now,
    getSignaturesForAddress:async address=>{
      if(address.toBase58()!==curve)return [];
      curvePages++;if(curvePages>4)return [];
      return Array.from({length:100},(_,i)=>({signature:`failed-${curvePages}-${i}`,slot:1000-curvePages*100-i,
        confirmationStatus:'finalized',blockTime:now-1,err:{InstructionError:[0,'failed']}}));
    }};
  const read=createDailyBonusUsdEvidenceIndex({rewardStore:{},store:{async read(){return structuredClone(state);},async update(fn){return fn(state);}},readPrice:async()=>{}});
  const input={connection,state,programId:mint,cluster:'devnet',day:'2026-12-02',now,
    eligibilityBasis:'settlement-time-v1',provisional:true,window:{start:now-43200,end:now}};
  assert.equal((await read(input)).complete,false);assert.equal(curvePages,4);
  assert.equal((await read(input)).complete,true);assert.equal(curvePages,5);
});

test('deadline interruption preserves completed SOL routes for the next live tick',async()=>{
  const keys=Array.from({length:4},()=>Keypair.generate().publicKey.toBase58());
  const data=Buffer.alloc(166);Buffer.from([23,183,248,55,96,216,172,96]).copy(data);NATIVE_MINT.toBuffer().copy(data,83);
  const state={launches:Object.fromEntries(keys.map(m=>[m,{...app.launches[mint],mint:m,creatorWallet:creator}]))};
  let pages=0,started;const fifth=new Promise(resolve=>{started=resolve;});
  const controller=new AbortController();
  const connection={getAccountInfo:async()=>({data}),getGenesisHash:async()=>SOLANA_GENESIS.devnet,
    getSlot:async()=>100,getBlockTime:async()=>now,getSignaturesForAddress:async()=>{
      pages++;if(pages===5){started();return new Promise(()=>{});}return [];
    }};
  const read=createDailyBonusUsdEvidenceIndex({rewardStore:{},store:{},readPrice:async()=>{}});
  const input={connection,state,programId:mint,cluster:'devnet',day:'2026-12-02',now,
    eligibilityBasis:'settlement-time-v1',provisional:true,window:{start:now-43200,end:now}};
  const interrupted=read({...input,signal:controller.signal});await fifth;
  controller.abort(new Error('Live deadline'));await assert.rejects(interrupted,/Live deadline/);
  assert.equal((await read(input)).complete,true);
  // Four completed routes survive; only the interrupted route is repeated.
  assert.equal(pages,13);
});

test('provisional paired settlement backfill resumes verified transaction chunks without rereading their prefix',async()=>{
  const refs=Array.from({length:16},(_,i)=>({signature:bs58.encode(Buffer.alloc(64,i+1)),slot:100-i,
    blockTime:now-1,confirmationStatus:'finalized',err:null}));
  const state={};let transactions=0;const cursors=[];
  const store={async read(){return structuredClone(state);},async update(fn){return fn(state);}};
  const connection={getSignaturesForAddress:async(_address,{before})=>{cursors.push(before||null);
    return refs.slice(before?refs.findIndex(row=>row.signature===before)+1:0);},
    getTransaction:async signature=>{transactions++;const ref=refs.find(row=>row.signature===signature);
      return {slot:ref.slot,blockTime:ref.blockTime,meta:{err:null,loadedAddresses:{}},
        transaction:{signatures:[signature],message:{accountKeys:[],instructions:[]}}};}};
  const input={connection,store,cluster:'devnet',programId:mint,mint,quoteMint:NATIVE_MINT.toBase58(),
    createdTimestamp:now-86400,progressive:true,pagesPerTick:1,transactionsPerTick:8};
  assert.equal((await scanPairedBonusSettlements(input)).complete,false);assert.equal(transactions,8);
  assert.equal((await scanPairedBonusSettlements(input)).complete,true);assert.equal(transactions,16);
  assert.deepEqual(cursors,[null,null,refs[7].signature]);
});

test('provisional paired head chunks cannot publish complete coverage before reaching their old anchor',async()=>{
  const refs=Array.from({length:17},(_,i)=>({signature:bs58.encode(Buffer.alloc(64,i+1)),slot:100-i,
    blockTime:now-1,confirmationStatus:'finalized',err:null}));
  const key=`devnet:${mint}:${NATIVE_MINT.toBase58()}`,old=refs.at(-1).signature;
  const state={v3TokenBonusScans:{[key]:{head:old,backfillBefore:old,backfillComplete:true}}};
  const store={async read(){return structuredClone(state);},async update(fn){return fn(state);}};
  const connection={getSignaturesForAddress:async(_address,{before})=>refs.slice(before?refs.findIndex(row=>row.signature===before)+1:0),
    getTransaction:async signature=>{const ref=refs.find(row=>row.signature===signature);
      return {slot:ref.slot,blockTime:ref.blockTime,meta:{err:null,loadedAddresses:{}},
        transaction:{signatures:[signature],message:{accountKeys:[],instructions:[]}}};}};
  const input={connection,store,cluster:'devnet',programId:mint,mint,quoteMint:NATIVE_MINT.toBase58(),
    createdTimestamp:now-86400,progressive:true,pagesPerTick:1,transactionsPerTick:8};
  assert.equal((await scanPairedBonusSettlements(input)).complete,false);
  assert.equal(state.v3TokenBonusScans[key].head,old);
  assert.equal((await scanPairedBonusSettlements(input)).complete,true);
  assert.equal(state.v3TokenBonusScans[key].head,refs[0].signature);
});

test('an interrupted paired source transaction keeps the previously verified durable cursor',async()=>{
  const refs=Array.from({length:5},(_,i)=>({signature:bs58.encode(Buffer.alloc(64,i+1)),slot:100-i,
    blockTime:now-1,confirmationStatus:'finalized',err:null}));
  const state={},controller=new AbortController();let reads=0,started;
  const third=new Promise(resolve=>{started=resolve;});
  const store={async read(){return structuredClone(state);},async update(fn){return fn(state);}};
  const connection={getSignaturesForAddress:async(_address,{before})=>refs.slice(before?refs.findIndex(row=>row.signature===before)+1:0),
    getTransaction:async signature=>{reads++;if(reads===3){started();return new Promise(()=>{});}
      const ref=refs.find(row=>row.signature===signature);return {slot:ref.slot,blockTime:ref.blockTime,
        meta:{err:null,loadedAddresses:{}},transaction:{signatures:[signature],message:{accountKeys:[],instructions:[]}}};}};
  const input={connection,store,cluster:'devnet',programId:mint,mint,quoteMint:NATIVE_MINT.toBase58(),
    createdTimestamp:now-86400,progressive:true,pagesPerTick:1,transactionsPerTick:8};
  const interrupted=scanPairedBonusSettlements({...input,connection:abortableBonusReads(connection,controller.signal)});
  await third;controller.abort(new Error('Interrupted source scan'));await assert.rejects(interrupted,/Interrupted source scan/);
  assert.equal(state.v3TokenBonusScans[`devnet:${mint}:${NATIVE_MINT.toBase58()}`].backfillBefore,refs[1].signature);
  assert.equal((await scanPairedBonusSettlements(input)).complete,true);assert.equal(reads,6);
});
