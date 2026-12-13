import {assertBonusRpc,assertBonusNetwork} from './daily-bonus-network.mjs';
import {PublicKey} from '@solana/web3.js';
import {readDailyBonusTrades} from './daily-bonus-evidence.mjs';
import {verifySolQuotedBonusLaunch} from './daily-bonus-quote-gate.mjs';
import {bonusWindowKey,provisionalBonusWindow} from './daily-bonus-schedule.mjs';
import {bonusQuoteAsset} from './daily-bonus-usd-score.mjs';
import {bonusUsdMicros} from './daily-bonus-helius-price.mjs';
import {bonusReferralUpline,assertReferralScoring} from './daily-bonus-referrals.mjs';
import {compareBonusRanks} from './daily-bonus.mjs';
import {trackProcessOperation} from './process-lifecycle.mjs';

export function rankLiveBonus(entries){
  const totals=new Map();
  for(const [wallet,amount]of entries){
    if(!/^[1-9]\d*$/.test(String(amount)))continue;
    try{if(!PublicKey.isOnCurve(new PublicKey(wallet).toBytes()))continue;}catch{continue;}
    totals.set(wallet,(totals.get(wallet)||0n)+BigInt(amount));
  }
  return [...totals].sort(compareBonusRanks)
    .slice(0,5).map(([wallet,score],i)=>({rank:i+1,wallet,scoreLamports:String(score),provisionalWinner:i<3}));
}

// Read-only preview. Never stored as a winner snapshot or used by payout code.
// Rotate one mint per refresh, retaining independent finalized trade evidence.
export function createLiveBonusReader({connection,programId,cluster='devnet',readTrades=readDailyBonusTrades,now=()=>Math.floor(Date.now()/1000)}){
  assertBonusNetwork(cluster);
  let startAt,rows=new Map(),checkedQuotes=new Set(),blockedReason=null,cursor=0,job,lastAttempt=0;
  return function read(state,start,end){
    if(startAt!==start){startAt=start;rows=new Map();checkedQuotes=new Set();blockedReason=null;cursor=0;lastAttempt=0;}
    const launches=Object.values(state.launches||{}).filter(row=>row.onchainVerified===true&&row.cluster===cluster
      &&row.pumpFeeRoute?.scope==='per-mint-v3'&&row.pumpFeeRoute.verified===true&&row.pumpFeeRoute.programId===programId
      &&Number.isSafeInteger(row.createdTimestamp)&&row.createdTimestamp<end);
    const allowed=new Set(launches.map(row=>row.mint));for(const key of rows.keys())if(!allowed.has(key))rows.delete(key);
    for(const key of checkedQuotes)if(!allowed.has(key))checkedQuotes.delete(key);
    if(!job&&!blockedReason&&launches.length&&now()-lastAttempt>=15){
      lastAttempt=now();const launch=launches[cursor++%launches.length],capturedStart=start,checkedAt=now();
      job=trackProcessOperation('daily-bonus-live-preview',()=>Promise.resolve().then(async()=>{
        await assertBonusRpc(connection,cluster);
        // Verify the whole cohort before showing a provisional winner. A paired
        // launch discovered later would invalidate an earlier SOL-only ranking.
        for(const candidate of launches){
          if(checkedQuotes.has(candidate.mint))continue;
          await verifySolQuotedBonusLaunch({connection,launch:candidate});
          if(startAt===capturedStart)checkedQuotes.add(candidate.mint);
        }
        if(startAt!==capturedStart)return null;
        return readTrades({connection,launch,cluster,window:{start,end:Math.min(end,checkedAt+1)},maxPages:3});
      }).then(result=>{
        if(startAt===capturedStart&&result?.coverage?.complete===true)rows.set(launch.mint,{rows:result.rows,checkedAt});
      }).catch(error=>{
        if(startAt!==capturedStart)return;
        rows.delete(launch.mint);
        if(error.code==='BONUS_PAIRED_PRICE_UNAVAILABLE')blockedReason=error.message;
      }).finally(()=>{job=null;}));
    }
    const seen=new Set(),entries=[];
    for(const value of rows.values())for(const row of value.rows){
      const key=`${row.signature}:${row.logIndex}:${row.mint}`;
      if(seen.has(key)||row.finalized!==true||row.blockTime<start||row.blockTime>=end||row.blockTime>now())continue;
      seen.add(key);entries.push([row.wallet,row.amountLamports]);
    }
    const completeQuotes=checkedQuotes.size===launches.length;
    return {status:blockedReason?'blocked':completeQuotes&&rows.size===launches.length?'observed':'partial',
      ...(blockedReason?{reason:blockedReason}:{}),indexedMints:rows.size,totalMints:launches.length,
      checkedAt:rows.size?new Date(Math.min(...[...rows.values()].map(row=>row.checkedAt))*1000).toISOString():null,
      traders:blockedReason||!completeQuotes?null:rankLiveBonus(entries)};
  };
}

// Provisional rankings share the finalized USD evidence path, with an isolated
// current-window index. They never create snapshots, assignments or payouts.
export function createLiveUsdBonusReader({connection,programId,cluster,readEvidence,schedule,now,maxReadMs=20_000,referralScoring}){
  assertReferralScoring(referralScoring);
  let startAt,job,lastAttempt=0,window,result,key,generation=0;
  const empty={status:'awaiting-finalized',traders:null,creators:null,referrals:null,indexedMints:0,totalMints:0,checkedAt:null};
  return function read(state,start,end){
    const launches=Object.values(state.launches||{}).filter(row=>row.onchainVerified===true&&row.cluster===cluster
      &&row.pumpFeeRoute?.scope==='per-mint-v3'&&row.pumpFeeRoute.verified===true&&row.pumpFeeRoute.programId===programId
      &&(!schedule.mints||schedule.mints.includes(row.mint))&&Number.isSafeInteger(row.createdTimestamp)&&row.createdTimestamp<end);
    const cohort=JSON.stringify(launches.sort((a,b)=>a.mint.localeCompare(b.mint)));
    if(startAt!==start||key!==cohort){generation++;job?.controller.abort(new Error('Provisional bonus window changed.'));
      job=null;startAt=start;key=cohort;result=null;window=null;lastAttempt=0;}
    if(!job&&now()>start&&now()-lastAttempt>=15){
      lastAttempt=now();window||={start,end:Math.min(now(),end)};
      const slice=window,capturedGeneration=generation,day=bonusWindowKey(start,schedule);
      const task={controller:new AbortController()};job=task;
      const timer=setTimeout(()=>task.controller.abort(new Error('Provisional common USD evidence timed out.')),maxReadMs);timer.unref?.();
      const aborted=new Promise((_,reject)=>task.controller.signal.addEventListener('abort',()=>reject(task.controller.signal.reason),{once:true}));
      aborted.catch(()=>{});
      task.promise=trackProcessOperation('daily-bonus-usd-preview',()=>Promise.resolve().then(async()=>{
        task.controller.signal.throwIfAborted();
        provisionalBonusWindow(day,now(),slice);
        if(typeof readEvidence!=='function')throw new Error('Historical common USD ranking reader is unavailable.');
        const evidence=await Promise.race([trackProcessOperation('daily-bonus-usd-evidence',()=>readEvidence({connection,state,programId,cluster,day,now:now(),
          qaMints:schedule.allMints?'*':schedule.mints,eligibilityBasis:'settlement-time-v1',provisional:true,window:slice,
          signal:task.controller.signal,referralScoring})),aborted]);
        if(capturedGeneration!==generation)return;
        if(evidence.complete===false){result={...empty,status:'indexing',reason:evidence.reason,totalMints:launches.length,
          ...(evidence.progress?{progress:evidence.progress}:{})};return;}
        const covered=new Set(evidence.coverage.filter(row=>row.complete===true).map(row=>row.mint));
        const appCoverage=evidence.referralTradeCoverage||[];
        if(appCoverage.some(row=>row.complete!==true||row.scope!=='app-fee-quote-receipts'))throw new Error('Incomplete app fee quote receipt coverage.');
        const appCovered=new Set(appCoverage.map(row=>row.mint));
        const allowed=new Set(launches.map(row=>row.mint));
        if(evidence.coverage.some(row=>row.complete!==true||!allowed.has(row.mint))||launches.some(row=>!covered.has(row.mint)))
          throw new Error('Complete finalized common USD coverage is required.');
        const groups={creators:new Map(),referrals:new Map(),traders:new Map()};
        for(const [kind,rows] of [['collections',evidence.collections],['trades',evidence.trades],...(referralScoring?[['referralTrades',evidence.referralTrades||[]]]:[])]){
          const seen=new Set();
          for(const row of rows){
            const id=kind==='trades'?`${row.signature}:${row.logIndex}:${row.mint}`:row.signature;
            if(seen.has(id))throw new Error('Duplicate provisional bonus evidence.');seen.add(id);
            const at=kind==='collections'?row.settlementBlockTime:row.blockTime,quote=bonusQuoteAsset(row.quoteMint,cluster);
            if(kind==='referralTrades'&&String(row.feeRaw)!==String(row.amountRaw))throw new Error('App referral score must use the verified full fee.');
            if(!(covered.has(row.mint)||kind==='referralTrades'&&appCovered.has(row.mint))||row.finalized!==true||!Number.isSafeInteger(at)||at<slice.start||at>=slice.end
              ||row.quoteAsset!==quote.asset||row.quoteDecimals!==quote.decimals
              ||bonusUsdMicros({asset:quote.asset,amountRaw:row.amountRaw,decimals:quote.decimals,tradeTime:at,priceEvidence:row.priceEvidence,cluster})!==String(row.scoreUsdMicros))
              throw new Error('Provisional common USD score lacks finalized evidence.');
            const add=(category,wallet)=>{const value=new PublicKey(wallet).toBase58();
              if(category==='traders'&&!PublicKey.isOnCurve(new PublicKey(value).toBytes()))return;
              groups[category].set(value,(groups[category].get(value)||0n)+BigInt(row.scoreUsdMicros));};
            if(kind==='trades')add('traders',row.wallet);
            else{
              if(kind==='collections')add('creators',row.creator);
              if(referralScoring){for(const recipient of bonusReferralUpline(row.referralUpline,kind==='collections'?row.creator:row.trader))if(recipient)add('referrals',recipient);}
              else if(row.referrer)add('referrals',row.referrer);
            }
          }
        }
        const ranks=Object.fromEntries(Object.entries(groups).map(([category,totals])=>[category,
          [...totals].filter(([,score])=>score>0n).sort(compareBonusRanks)
            .slice(0,5).map(([wallet,score],index)=>({rank:index+1,wallet,scoreUsdMicros:String(score),provisionalWinner:index<3}))]));
        result={status:'observed',...ranks,indexedMints:covered.size,totalMints:launches.length,
          checkedAt:new Date(slice.end*1000).toISOString()};window=null;
      }).catch(error=>{if(capturedGeneration===generation){result={...empty,status:task.controller.signal.aborted?'indexing':'blocked',reason:error.message,totalMints:launches.length};}})
        .finally(()=>{clearTimeout(timer);if(job===task)job=null;}));
    }
    return result||{...empty,totalMints:launches.length};
  };
}
