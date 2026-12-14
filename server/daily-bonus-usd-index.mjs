import { PublicKey } from '@solana/web3.js';
import { bondingCurvePda } from '@pump-fun/pump-sdk';
import { canonicalPumpPoolPda, getPumpAmmProgram } from '@pump-fun/pump-swap-sdk';
import { NATIVE_MINT } from '@solana/spl-token';
import { createDailyBonusEvidenceIndex } from './daily-bonus-index.mjs';
import { resolveUsdBonusLaunchQuotes } from './daily-bonus-quote-gate.mjs';
import { readDailyBonusTradeRows } from './daily-bonus-evidence.mjs';
import { scoreBonusQuoteUsd } from './daily-bonus-usd-score.mjs';
import { scanPairedBonusSettlements } from './daily-bonus-paired-scan.mjs';
import { verifyStoredPairedBonusConversion } from './daily-bonus-paired-conversion.mjs';
import { verifyStoredPairedBonusSettlement } from './daily-bonus-paired-settlement.mjs';
import { deriveAgencyPolicyV3 } from '../mint-router-v3-token.js';
import { deriveMintAutomationV3, verifyMintAutomationV3 } from '../mint-automation-v3.js';
import {provisionalBonusWindow} from './daily-bonus-schedule.mjs';
import {abortableBonusReads} from './daily-bonus-read-scope.mjs';
import {bonusReferralFields,assertReferralScoring,readBonusReferralTrades} from './daily-bonus-referrals.mjs';
import {requireGenerationBoundaryAdmission} from './devnet-generation-financial-boundary.mjs';
import {createGenerationDailyObservation} from './devnet-generation-daily-boundary.mjs';

const compare=(a,b)=>a===b?0:a<b?-1:1;

export async function readPairedBonusReferrals({connection,programId,launch,referralScoring}) {
  const address=deriveMintAutomationV3(programId,launch.mint);
  const info=await connection.getAccountInfo(address,'finalized');
  if (!info) throw new Error('Paired Daily bonus needs a frozen on-chain referral upline.');
  const data=Buffer.from(info.data);
  if (data.length!==233) throw new Error('Paired Daily bonus automation record is invalid.');
  const recipients=Array.from({length:4},(_,index)=>new PublicKey(data.subarray(104+index*32,136+index*32)));
  if (!verifyMintAutomationV3(info,{programId,mint:launch.mint,creator:launch.creatorWallet,
    policy:deriveAgencyPolicyV3(programId,launch.mint),recipients}))
    throw new Error('Paired Daily bonus frozen recipient record differs from the mint policy.');
  const upline=recipients.slice(1).map(key=>key.equals(PublicKey.default)?null:key.toBase58());
  return {referrer:upline[0],...bonusReferralFields(upline,launch.creatorWallet,referralScoring)};
}

async function pairedTrades({connection,launch,quoteMint,window,cluster,score,limitPages=20,
  checkpoint={rows:[],routes:{}},pagesPerTick=Infinity,transactionsPerTick=Infinity}) {
  const mint=new PublicKey(launch.mint),pool=canonicalPumpPoolPda(mint,quoteMint);
  const coder=getPumpAmmProgram(connection).coder.events;
  let pages=0,transactions=0;
  for (const address of [bondingCurvePda(mint),pool]) {
    const route=checkpoint.routes[address.toBase58()]||={before:null,complete:false,previousSlot:Number.MAX_SAFE_INTEGER,
      seen:new Set(),pending:[],pages:0};
    while(!route.complete){
      if(!route.pending.length){
      if(pages>=pagesPerTick)return {complete:false,rows:checkpoint.rows};
      if(route.pages>=limitPages)throw new Error('Paired bonus trade coverage exceeds the page limit.');
      const refs=await connection.getSignaturesForAddress(address,{limit:100,...(route.before?{before:route.before}:{})},'finalized');
      pages++;route.pages++;
      if (!Array.isArray(refs)||refs.length>100)throw new Error('Paired bonus trade history page is invalid.');
      for (const ref of refs) {
        if (route.seen.has(ref.signature)||ref.confirmationStatus!=='finalized'
          ||!Number.isSafeInteger(ref.slot)||ref.slot>route.previousSlot||!Number.isSafeInteger(ref.blockTime))
          throw new Error('Paired bonus trade history has an ordering or finality gap.');
        route.seen.add(ref.signature);route.previousSlot=ref.slot;
      }
      route.pending=refs;route.endAfterPage=refs.length<100||refs.some(ref=>ref.blockTime<window.start);
      route.nextBefore=refs.at(-1)?.signature||route.before;
      }
      while(route.pending.length){
        const ref=route.pending[0];
        if(ref.err||ref.blockTime<window.start||ref.blockTime>=window.end){route.pending.shift();continue;}
        if(transactions>=transactionsPerTick)return {complete:false,rows:checkpoint.rows};
        const transaction=await connection.getTransaction(ref.signature,{commitment:'finalized',maxSupportedTransactionVersion:1});
        transactions++;
        const decoded=await readDailyBonusTradeRows({connection,transaction,reference:ref,mint,pool,
          cluster,quoteMint,decodePoolEvent:coder.decode.bind(coder)});
        const scored=[];
        for(const row of decoded)scored.push({...row,...await score({quoteMint,
          amountRaw:row.amountRaw,at:row.blockTime})});
        checkpoint.rows.push(...scored);route.pending.shift();
      }
      route.before=route.nextBefore;route.complete=route.endAfterPage;
    }
  }
  return {complete:true,rows:checkpoint.rows};
}

// Preserve the reviewed SOL index and its old snapshots. Add paired claims and
// trades only after complete token-ledger backfill, exact conversion attribution
// and historical USD price evidence for every finalized score.
export function createDailyBonusUsdEvidenceIndex({rewardStore,store,readPrice,generation}) {
  const readSol=createDailyBonusEvidenceIndex({rewardStore,store,generation});
  let liveKey,liveSession;
  const priceCache=new Map();
  const score=async ({quoteMint,cluster,amountRaw,at,signal})=>{
    signal?.throwIfAborted();
    const key=`${cluster}:${quoteMint}:${at}`;
    let evidence=priceCache.get(key);
    if(!evidence){
      evidence=await scoreBonusQuoteUsd({quoteMint,cluster,amountRaw,at,readPrice,signal});
      signal?.throwIfAborted();
      if(priceCache.size>=5000)priceCache.delete(priceCache.keys().next().value);
      priceCache.set(key,evidence.priceEvidence);
      return evidence;
    }
    return scoreBonusQuoteUsd({quoteMint,cluster,amountRaw,at,signal,
      readPrice:async()=>evidence});
  };
  return async function read({connection,state,programId,cluster='devnet',day,now,qaMints,eligibilityBasis,provisional=false,window:liveWindow,signal,referralScoring}) {
    const admission=requireGenerationBoundaryAdmission(generation);
    if(admission){admission.assertStoreBindings({store,rewardStore});await admission.assertReleaseCurrent();}
    assertReferralScoring(referralScoring);
    signal?.throwIfAborted();connection=abortableBonusReads(connection,signal);
    if(eligibilityBasis!=='settlement-time-v1')throw new Error('Common USD bonus ranking requires finalized settlement-time evidence.');
    const {dailyBonusWindow}=await import('./daily-bonus.mjs');
    const window=provisional?provisionalBonusWindow(day,now,liveWindow):dailyBonusWindow(day,now);
    if(provisional){const key=`${cluster}:${programId}:${day}:${window.end}:${referralScoring||'direct-v1'}`;
      if(key!==liveKey){liveKey=key;const quotes=new Map();
        const {checkpointStore,observation}=await createGenerationDailyObservation({generation,store,rewardStore});
        const {checkpointStore:pairedStore,observation:pairedObservation}=await createGenerationDailyObservation({generation,store,rewardStore,initialState:state});
        liveSession={quotes,paired:new Map(),readSol:createDailyBonusEvidenceIndex({pagesPerTick:8,transactionsPerTick:8,
          verifyQuotes:async({launches})=>{if(launches.some(row=>!quotes.get(row.mint)?.equals(NATIVE_MINT)))throw new Error('Finalized SOL quote evidence is incomplete.');},
          rewardStore:checkpointStore,store,generation,observation}),pairedStore,pairedObservation};}}
    const session=provisional?liveSession:null,readSolEvidence=session?.readSol||readSol;
    const launches=Object.values(state.launches||{}).filter(row=>row.onchainVerified===true
      &&row.cluster===cluster&&row.pumpFeeRoute?.scope==='per-mint-v3'
      &&row.pumpFeeRoute.programId===programId&&row.pumpFeeRoute.verified===true
      &&(!window.qa||qaMints==='*'||qaMints?.includes(row.mint))
      &&Number.isSafeInteger(row.createdTimestamp)&&row.createdTimestamp<window.end);
    const needed=session?launches.filter(row=>!session.quotes.has(row.mint)):launches;
    const quotes=await resolveUsdBonusLaunchQuotes({connection,launches:session?needed.slice(0,8):needed,cluster,
      ...(session?{quotes:session.quotes}:{})});
    if(session&&launches.some(row=>!quotes.has(row.mint)))return {complete:false,day,reason:'Verifying finalized quote coverage.'};
    const solLaunches=launches.filter(row=>quotes.get(row.mint)?.equals(NATIVE_MINT));
    const pairedLaunches=launches.filter(row=>quotes.get(row.mint)&&!quotes.get(row.mint).equals(NATIVE_MINT));
    const ineligibleLaunches=launches.filter(row=>quotes.get(row.mint)===null);
    // A single unsupported quote can change all three common-USD rankings.
    // Do not finalize a partial snapshot or pay the supported launches while
    // that launch's trades and settlement fees are absent from the evidence.
    if(ineligibleLaunches.length)throw new Error(`Daily bonus common USD ranking is blocked: ${ineligibleLaunches.length} launch(es) lack reviewed historical USD price evidence (${ineligibleLaunches.map(row=>row.mint).sort().join(', ')}).`);
    const solState={...state,launches:Object.fromEntries(solLaunches.map(row=>[row.mint,row]))};
    const sol=await readSolEvidence({connection,state:solState,programId,cluster,day,now,qaMints,eligibilityBasis,provisional,window,referralScoring,skipAppReferralTrades:true});
    if(sol.complete===false)return sol;
    const collections=[];
    for(const row of sol.collections)collections.push({...row,...await score({quoteMint:NATIVE_MINT,cluster,
      amountRaw:row.amountLamports,at:row.settlementBlockTime,signal})});
    const trades=[];
    for(const row of sol.trades)trades.push({...row,...await score({quoteMint:NATIVE_MINT,cluster,
      amountRaw:row.amountLamports,at:row.blockTime,signal})});
    const coverage=[...sol.coverage];
    for(const launch of pairedLaunches.sort((a,b)=>compare(a.mint,b.mint))) {
      const quoteMint=quotes.get(launch.mint);
      const pairedStore=session?.pairedStore||store;
      const scanned=await scanPairedBonusSettlements({connection,store:pairedStore,cluster,programId,generation,observation:session?.pairedObservation,
        mint:launch.mint,quoteMint:quoteMint.toBase58(),createdTimestamp:launch.createdTimestamp,
        ...(session?{progressive:true,pagesPerTick:1,transactionsPerTick:8}:{})});
      if(!scanned.complete)return {complete:false,day,reason:'Backfilling paired-token bonus settlements.'};
      const fresh=await pairedStore.read();
      const conversions=Object.values(fresh.v3TokenBonusConversions||{}).filter(row=>row.cluster===cluster
        &&row.programId===programId&&row.mint===launch.mint&&row.quoteMint===quoteMint.toBase58()
        &&row.status==='finalized');
      const sourceMap=new Map(Object.values(fresh.v3TokenBonusSources||{}).filter(row=>row.cluster===cluster
        &&row.programId===programId&&row.mint===launch.mint&&row.quoteMint===quoteMint.toBase58())
        .map(row=>[row.signature,row]));
      for(const source of sourceMap.values())
        await verifyStoredPairedBonusSettlement({connection,source,programId,cluster});
      for(const conversion of conversions)
        await verifyStoredPairedBonusConversion({connection,programId,cluster,conversion,sources:sourceMap});
      const windowSources=Object.values(fresh.v3TokenBonusSources||{}).filter(row=>row.cluster===cluster
        &&row.programId===programId&&row.mint===launch.mint&&row.quoteMint===quoteMint.toBase58()
        &&row.blockTime>=window.start&&row.blockTime<window.end);
      // A trade-only window has no settled fee recipient to attribute. Do not
      // require a future settlement's automation record for its trader scores.
      const attribution=windowSources.length?await readPairedBonusReferrals({connection,programId,launch,referralScoring}):{referrer:null};
      for(const source of windowSources){
        const portions=conversions.flatMap(row=>(row.allocations||[]).filter(item=>item.settlementSignature===source.signature));
        const spent=portions.reduce((sum,row)=>sum+BigInt(row.spentQuoteRaw),0n);
        if(spent!==BigInt(source.bonusQuoteRaw))return {complete:false,day,
          reason:'Waiting for exact paired-token Daily bonus conversion into SOL.'};
        const communityLamports=portions.reduce((sum,row)=>sum+BigInt(row.receivedLamports),0n);
        collections.push({signature:source.signature,settlementSignature:source.signature,
          mint:launch.mint,creator:launch.creatorWallet,...attribution,blockTime:source.blockTime,
          settlementBlockTime:source.blockTime,finalized:true,amountRaw:source.grossQuoteRaw,
          communityLamports:String(communityLamports),
          dailyBonusVersion:launch.feeDistribution?.fixedFunded?.communityRewards?.dailyBonus?.version||null,
          ...await score({quoteMint,cluster,amountRaw:source.grossQuoteRaw,at:source.blockTime,signal})});
      }
      if(session&&!session.paired.has(launch.mint))session.paired.set(launch.mint,{rows:[],routes:{}});
      const paired=await pairedTrades({connection,launch,quoteMint,window,cluster,
        score:input=>score({...input,cluster,signal}),...(session?{checkpoint:session.paired.get(launch.mint),pagesPerTick:4,transactionsPerTick:8}:{})});
      if(!paired.complete)return {complete:false,day,reason:'Indexing finalized paired-token trades.'};
      trades.push(...paired.rows);
      coverage.push({mint:launch.mint,complete:true,routes:2,paired:true,settlementHistoryComplete:true});
    }
    const app=await readBonusReferralTrades({connection,state,cluster,window,mints:new Set(launches.map(row=>row.mint)),referralScoring,score,signal,generation});
    if(app.complete===false)return app;
    return {complete:true,eligibilityBasis,scoringBasis:'common-usd-v2',collections,trades,coverage,...app};
  };
}
