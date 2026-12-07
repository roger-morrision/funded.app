import { PUMP_SDK, PUMP_PROGRAM_ID, bondingCurvePda, isSolLikeQuoteMint } from '@pump-fun/pump-sdk';
import {successfulEventLogs} from './trade-event-logs.mjs';
import { NATIVE_MINT } from '@solana/spl-token';
import { summarizeTrending } from '../market-trending.js';
import { PUMP_AMM_PROGRAM_ID, canonicalPumpPoolPda, getPumpAmmProgram } from '@pump-fun/pump-swap-sdk';
import {PublicKey} from '@solana/web3.js';
import {fetchVerifiedPoolSnapshot} from '../pump-trading.js';
import {readCoinDisplaySnapshot} from '../coin-display-snapshot.js';
import {createSolUsdQuoteReader} from './price-quote.mjs';
import {completeFinalizedEventReceipt} from './finalized-event-receipt.mjs';

// USDC-quoted Pump curves (Devnet test USDC and Mainnet USDC), 6 decimals.
const USDC_QUOTES = new Set(['4zMMC9srt5Ri5X14GAgXhaHii3GnPAEERYPJgZJDncDU','EPjFWdd5AufqSSqeM2qN1xzybapC8G4wEGGkZwyTDt1v']);
const sharedSolUsd = createSolUsdQuoteReader();
// Express a USDC-quoted trade in SOL terms so volume and price stay comparable.
// Returns null when the trade's quote is unsupported or no SOL/USD price exists.
export function tradeInSolTerms(trade, solUsd) {
  if (!trade.quoteMint || isSolLikeQuoteMint(new PublicKey(trade.quoteMint))) return trade;
  const micros = Math.round(Number(solUsd?.priceUsd) * 1e6);
  if (!USDC_QUOTES.has(trade.quoteMint) || !Number.isSafeInteger(micros) || micros <= 0) return null;
  const units = trade.quoteAmountRaw > 0n ? trade.quoteAmountRaw : trade.solLamports;
  return { ...trade, quoteUnits: units, solLamports: units * 1_000_000_000n / BigInt(micros),
    priceRatio: trade.priceRatio * 1e9 / micros, solTerms: 'usdc-converted' };
}

const TRADE_EVENT_DISCRIMINATOR = Buffer.from([189, 219, 127, 211, 78, 230, 97, 238]);
const DAY_SECONDS = 24 * 60 * 60;
const MAX_SIGNATURE_PAGES = 3;
const ACTIVITY_WINDOWS = { '5m': 5 * 60, '1h': 60 * 60, '6h': 6 * 60 * 60, '24h': DAY_SECONDS };

function summarizeActivityWindow(records, cutoffSeconds, complete, sinceLaunch = false, nowSeconds = cutoffSeconds + DAY_SECONDS) {
  const selected = records.filter(item => item.blockTime >= cutoffSeconds);
  const priced = selected.filter(item => Number.isFinite(item.priceRatio))
    .sort((a, b) => b.blockTime - a.blockTime || a.order - b.order);
  const prior = records.filter(item => item.blockTime < cutoffSeconds && Number.isFinite(item.priceRatio))
    .sort((a, b) => b.blockTime - a.blockTime || a.order - b.order);
  const latest = priced[0];
  const baseline = prior[0] || (sinceLaunch && priced.length > 1 ? priced.at(-1) : null);
  const changePercent = complete && latest && baseline && baseline.priceRatio > 0 && latest !== baseline
    ? (latest.priceRatio / baseline.priceRatio - 1) * 100 : null;
  const buy = selected.filter(item => item.isBuy === true);
  const sell = selected.filter(item => item.isBuy === false);
  const totalLamports = selected.reduce((sum, item) => sum + item.solLamports, 0n);
  const buyLamports = buy.reduce((sum, item) => sum + item.solLamports, 0n);
  const sellLamports = sell.reduce((sum, item) => sum + item.solLamports, 0n);
  const largestLamports = selected.reduce((largest, item) => item.solLamports > largest ? item.solLamports : largest, 0n);
  return {
    trending: summarizeTrending(selected, cutoffSeconds, nowSeconds),
    tradeCount: selected.length,
    buyCount: buy.length,
    sellCount: sell.length,
    volumeSol: Number(totalLamports) / 1_000_000_000,
    buyVolumeSol: Number(buyLamports) / 1_000_000_000,
    sellVolumeSol: Number(sellLamports) / 1_000_000_000,
    traderCount: new Set(selected.map(item => item.trader).filter(Boolean)).size,
    largestTradeSol: Number(largestLamports) / 1_000_000_000,
    priceChangePercent: Number.isFinite(changePercent) ? changePercent : null,
    priceChangeBasis: changePercent == null ? null : prior.length ? 'window' : 'since-first-trade',
    coverage: complete ? 'complete' : 'partial',
  };
}

// Market views read SOL-quoted trades only; launch checks pass `anyQuote` so a
// coin paired with a token (USDC, ...) is verified from its paired-token trades.
export function decodePumpTrades(logMessages, mint, { anyQuote = false } = {}) {
  const trades = [];
  for (const log of logMessages || []) {
    if (!log.startsWith('Program data: ')) continue;
    const bytes = Buffer.from(log.slice('Program data: '.length), 'base64');
    if (bytes.length < 8 || !bytes.subarray(0, 8).equals(TRADE_EVENT_DISCRIMINATOR)) continue;
    try {
      const event = PUMP_SDK.decodeTradeEventBc(bytes.subarray(8));
      if (!event.mint.equals(mint) || (!anyQuote && !isSolLikeQuoteMint(event.quoteMint))) continue;
      const quoteReserves = Number(event.virtualQuoteReserves.toString());
      const tokenReserves = Number(event.virtualTokenReserves.toString());
      const priceRatio = quoteReserves > 0 && tokenReserves > 0 ? quoteReserves / tokenReserves : NaN;
      trades.push({
        solLamports: BigInt(event.solAmount.toString()),
        tokenAmountRaw: BigInt(event.tokenAmount.toString()),
        isBuy: Boolean(event.isBuy),
        trader: event.user.toBase58(),
        quoteMint: event.quoteMint ? event.quoteMint.toBase58() : null,
        // Non-SOL curves report the quote amount here; solAmount stays zero.
        quoteAmountRaw: event.quoteAmount != null ? BigInt(event.quoteAmount.toString()) : null,
        priceRatio,
      });
    } catch { /* Ignore events from other Pump layouts or programs. */ }
  }
  return trades;
}

export function decodePumpSwapTrades(logMessages, pool, decodeEvent, {quoteMint = NATIVE_MINT} = {}) {
  const trades = [];
  const expectedPool = pool.toBase58();
  const ammProgram = PUMP_AMM_PROGRAM_ID.toBase58();
  const programStack = [];
  for (const log of logMessages || []) {
    const invocation = /^Program ([1-9A-HJ-NP-Za-km-z]+) invoke \[\d+\]$/.exec(log);
    if (invocation) { programStack.push(invocation[1]); continue; }
    const completion = /^Program ([1-9A-HJ-NP-Za-km-z]+) (?:success|failed:.*)$/.exec(log);
    if (completion) {
      if (programStack.at(-1) === completion[1]) programStack.pop();
      else programStack.length = 0;
      continue;
    }
    if (programStack.at(-1) !== ammProgram || !log.startsWith('Program data: ')) continue;
    try {
      const event = decodeEvent(log.slice('Program data: '.length));
      const isBuy = event?.name === 'buyEvent';
      if (!isBuy && event?.name !== 'sellEvent') continue;
      const data = event.data;
      if (data.pool.toBase58() !== expectedPool) continue;
      const solLamports = BigInt((isBuy ? data.userQuoteAmountIn : data.userQuoteAmountOut).toString());
      const tokenAmountRaw = BigInt((isBuy ? data.baseAmountOut : data.baseAmountIn).toString());
      const baseReserves = Number(data.poolBaseTokenReserves.toString());
      const quoteReserves = Number(data.poolQuoteTokenReserves.toString()) + Number(data.virtualQuoteReserves.toString());
      if (solLamports <= 0n || tokenAmountRaw <= 0n) continue;
      trades.push({ solLamports, quoteMint:quoteMint.toBase58(),
        quoteAmountRaw:quoteMint.equals(NATIVE_MINT) ? null : solLamports,
        tokenAmountRaw, isBuy, trader:data.user.toBase58(),
        priceRatio:baseReserves > 0 && quoteReserves > 0 ? quoteReserves / baseReserves : NaN });
    } catch { /* Ignore unrelated or unsupported PumpSwap events. */ }
  }
  return trades;
}

export function summarizePumpTrades(records, { cutoffSeconds, complete, sinceLaunch = false, observedComplete = complete }) {
  const recent = records.filter(item => item.blockTime >= cutoffSeconds).sort((a, b) => b.blockTime - a.blockTime || a.order - b.order);
  const older = records.filter(item => item.blockTime < cutoffSeconds).sort((a, b) => b.blockTime - a.blockTime || a.order - b.order);
  const pricedRecent = recent.filter(item => Number.isFinite(item.priceRatio));
  const volumeLamports = recent.reduce((sum, item) => sum + item.solLamports, 0n);
  const buyVolumeLamports = recent.reduce((sum, item) => sum + (item.isBuy === true ? item.solLamports : 0n), 0n);
  const sellVolumeLamports = recent.reduce((sum, item) => sum + (item.isBuy === false ? item.solLamports : 0n), 0n);
  const latest = pricedRecent[0];
  const baseline = older.find(item => Number.isFinite(item.priceRatio)) || (complete && sinceLaunch && pricedRecent.length > 1 ? pricedRecent.at(-1) : null);
  const changePercent = complete && latest && baseline && baseline.priceRatio > 0 && latest !== baseline
    ? (latest.priceRatio / baseline.priceRatio - 1) * 100 : null;
  const observedLamports = records.reduce((sum, item) => sum + item.solLamports, 0n);
  const nowSeconds = cutoffSeconds + DAY_SECONDS;
  const activityWindows = Object.fromEntries(Object.entries(ACTIVITY_WINDOWS).map(([period, seconds]) =>
    [period, summarizeActivityWindow(records, nowSeconds - seconds, complete, sinceLaunch, nowSeconds)]));
  return {
    activityWindows,
    observedVolumeSol: Number(observedLamports) / 1_000_000_000,
    observedTradeCount: records.length,
    observedCoverage: observedComplete ? 'complete' : 'partial',
    poolTradeCount24h: recent.filter(item => item.route === 'pool').length,
    volume24hSol: Number(volumeLamports) / 1_000_000_000,
    buyVolume24hSol: Number(buyVolumeLamports) / 1_000_000_000,
    sellVolume24hSol: Number(sellVolumeLamports) / 1_000_000_000,
    tradeCount24h: recent.length,
    buyCount24h: recent.filter(item => item.isBuy === true).length,
    sellCount24h: recent.filter(item => item.isBuy === false).length,
    recentTrades: recent.filter(item => item.signature && item.trader && typeof item.isBuy === 'boolean').slice(0, 20).map(item => ({
      signature: item.signature,
      route: item.route || 'curve',
      blockTime: item.blockTime,
      side: item.isBuy ? 'buy' : 'sell',
      solLamports: item.solLamports.toString(),
      tokenAmountRaw: item.tokenAmountRaw.toString(),
      trader: item.trader,
      priceRatio: Number.isFinite(item.priceRatio) ? item.priceRatio : null,
    })),
    priceChangePercent: Number.isFinite(changePercent) ? changePercent : null,
    priceChangeBasis: changePercent == null ? null : older.length ? '24h' : 'since-first-trade',
    coverage: complete ? 'complete' : 'partial',
  };
}

export async function readPumpMarketActivity({ connection, mint, poolAddress, readPool=fetchVerifiedPoolSnapshot, readSolUsd=sharedSolUsd,
  nowSeconds = Math.floor(Date.now() / 1000), maxSignatures = 50, cluster='devnet',
  completeReceipt=completeFinalizedEventReceipt }) {
  const cutoffSeconds = nowSeconds - DAY_SECONDS;
  let quoteMint=NATIVE_MINT, pairedCurveComplete=false;
  if(!poolAddress){
    const curveAccount=await connection.getAccountInfo(bondingCurvePda(mint),'confirmed');
    if(curveAccount?.owner?.equals(PUMP_PROGRAM_ID)){
      const curve=PUMP_SDK.decodeBondingCurveNullable(curveAccount);
      if(!curve?.quoteMint)throw new Error('Market quote mint could not be verified.');
      if(!isSolLikeQuoteMint(curve.quoteMint)){
        quoteMint=curve.quoteMint;
        pairedCurveComplete=Boolean(curve.complete);
      }
    }
  }
  const pool = poolAddress ? new PublicKey(poolAddress) : canonicalPumpPoolPda(mint, quoteMint);
  // The configured platform token can use a noncanonical Devnet pool. Prove
  // its mint, SOL quote and vault custody before accepting its trade history.
  let poolLookupFailed=false;
  const poolAccount = await connection.getAccountInfo?.(pool, 'confirmed').catch(()=>{poolLookupFailed=true;return null;});
  if(poolAddress&&poolAccount)await readPool({connection,mint,poolAddress:pool.toBase58()});
  let poolVerified = poolAccount?.owner?.equals(PUMP_AMM_PROGRAM_ID) === true;
  if(!quoteMint.equals(NATIVE_MINT)){
    const snapshot=poolVerified ? await readCoinDisplaySnapshot({connection,mint}) : null;
    poolVerified=Boolean(snapshot?.pool?.pool === pool.toBase58());
    if(pairedCurveComplete&&!poolVerified)poolLookupFailed=true;
  }
  const routes = [{ kind:'curve', address:bondingCurvePda(mint) }];
  if (poolVerified) routes.push({ kind:'pool', address:pool });
  // Page back until the 24h window (plus one older receipt) is covered or the page cap is hit.
  // `capped` means more in-window history exists than was read; `exhausted` means the whole
  // address history was read.
  const scans = await Promise.all(routes.map(async route => {
    const signatures=[];let before,capped=false,exhausted=false;
    try{
      for(let page=0;page<MAX_SIGNATURE_PAGES;page+=1){
        const rows=await connection.getSignaturesForAddress(route.address,{limit:maxSignatures,...(before?{before}:{})},'confirmed');
        signatures.push(...rows);
        if(rows.length<maxSignatures){exhausted=true;break;}
        if(rows.some(item=>item.blockTime!=null&&item.blockTime<cutoffSeconds))break;
        if(page===MAX_SIGNATURE_PAGES-1)capped=true;
        before=rows.at(-1).signature;
      }
      return {...route,signatures,failed:false,capped,exhausted};
    }catch{return {...route,signatures:[],failed:true,capped:false,exhausted:false};}
  }));
  if (scans.every(scan => !scan.signatures.length)) return { poolHistoryCoverage: 'unavailable', observedVolumeSol: null, observedTradeCount: null, observedCoverage: 'unavailable', volume24hSol: null, buyVolume24hSol: null, sellVolume24hSol: null, tradeCount24h: null, poolTradeCount24h: 0, buyCount24h: null, sellCount24h: null, recentTrades: [], activityWindows: null, priceChangePercent: null, priceChangeBasis: null, coverage: 'unavailable' };
  const firstOlder = scans.some(scan => scan.signatures.some(item => item.blockTime != null && item.blockTime < cutoffSeconds));
  const selectedBySignature = new Map();
  let solUsd;
  let omittedHistory=false;
  for (const scan of scans) {
    // Read the current window plus one earlier receipt per route for a possible
    // baseline. Older receipts must not starve a current 24-hour activity scan.
    let olderSelected=false;
    for (const item of scan.signatures.filter(item => !item.err && item.blockTime != null)) {
      if(item.blockTime<cutoffSeconds){
        if(olderSelected){omittedHistory=true;continue;}
        olderSelected=true;
      }
      const entry = selectedBySignature.get(item.signature) || { ...item, routes:new Set() };
      entry.routes.add(scan.kind);
      selectedBySignature.set(item.signature, entry);
    }
  }
  const selected = [...selectedBySignature.values()].sort((a, b) => b.blockTime - a.blockTime || a.signature.localeCompare(b.signature));
  const poolEventCoder = poolVerified ? getPumpAmmProgram(connection).coder.events : null;
  const decodePoolEvent = poolEventCoder?.decode.bind(poolEventCoder);
  const records = [];
  let missingTransactions = false,missingRecentTransactions=false,unpricedTrades=false;
  for (let start = 0; start < selected.length; start += 4) {
    const group = selected.slice(start, start + 4);
    const transactions = await Promise.all(group.map(item => connection.getTransaction(item.signature, { commitment: 'confirmed', maxSupportedTransactionVersion: 1 }).catch(() => null)));
    for (let index = 0; index < group.length; index += 1) {
      let transaction = transactions[index];
      let events;
      try{
        if(!transaction||transaction.meta?.err!==null||transaction.slot!==group[index].slot
          ||transaction.transaction?.signatures?.[0]!==group[index].signature
          ||!Number.isSafeInteger(transaction.blockTime)||transaction.blockTime!==group[index].blockTime
          ||transaction.blockTime>nowSeconds)throw Error('Receipt identity differs.');
        try{events=successfulEventLogs(transaction.meta.logMessages);}
        catch(error){
          if(!['logs-incomplete','logs-unavailable'].includes(error.reason))throw error;
          const finalized=await connection.getTransaction(group[index].signature,{commitment:'finalized',maxSupportedTransactionVersion:1});
          transaction=await completeReceipt({connection,transaction:finalized,signature:group[index].signature,cluster});
          events=successfulEventLogs(transaction.meta.logMessages);
        }
      }catch{missingTransactions=true;if(group[index].blockTime>=cutoffSeconds)missingRecentTransactions=true;continue;}
      const blockTime = transaction.blockTime;
      for(const event of events){
        const curve=group[index].routes.has('curve')&&event.program===PUMP_PROGRAM_ID.toBase58();
        const amm=group[index].routes.has('pool')&&event.program===PUMP_AMM_PROGRAM_ID.toBase58();
        if(!curve&&!amm)continue;
        let trades=curve?decodePumpTrades([event.log],mint,{anyQuote:true}):decodePumpSwapTrades([
          `Program ${event.program} invoke [1]`,event.log,`Program ${event.program} success`],pool,decodePoolEvent,{quoteMint});
        if(trades.some(t=>t.quoteMint&&!isSolLikeQuoteMint(new PublicKey(t.quoteMint)))){
          solUsd??=await readSolUsd().catch(()=>null);
          const priced=trades.map(t=>tradeInSolTerms(t,solUsd));
          if(priced.some(row=>!row))unpricedTrades=true;
          trades=priced.filter(Boolean);
        }
        for(const trade of trades)records.push({...trade,route:curve?'curve':'pool',signature:group[index].signature,blockTime,order:start+index});
      }
    }
  }
  const complete = !poolLookupFailed && !unpricedTrades && !missingRecentTransactions && scans.every(scan => !scan.failed && !scan.capped && scan.signatures.every(item => item.blockTime != null));
  const observedComplete = !omittedHistory && !poolLookupFailed && !unpricedTrades && !missingTransactions && scans.every(scan => !scan.failed && scan.exhausted
    && scan.signatures.every(item => item.blockTime != null));
  return {
    ...summarizePumpTrades(records, { cutoffSeconds, complete, observedComplete,
      sinceLaunch:!firstOlder && scans.every(scan => !scan.failed && scan.exhausted) }),
    poolHistoryCoverage: poolVerified ? (complete ? 'complete' : 'partial') : 'unavailable',
  };
}
