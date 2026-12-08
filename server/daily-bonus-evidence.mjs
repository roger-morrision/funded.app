import { PublicKey } from '@solana/web3.js';
import { bondingCurvePda, PUMP_PROGRAM_ID, isSolLikeQuoteMint } from '@pump-fun/pump-sdk';
import { canonicalPumpPoolPda, PUMP_AMM_PROGRAM_ID, getPumpAmmProgram } from '@pump-fun/pump-swap-sdk';
import { NATIVE_MINT } from '@solana/spl-token';
import {assertBonusRpc} from './daily-bonus-network.mjs';
import {financialRecordNetwork} from './financial-network.mjs';
import { decodePumpTrades, decodePumpSwapTrades } from './coin-market.mjs';
import { successfulEventLogs } from './product-trade-index.mjs';
import { migrationOnlyProof } from './product-migration-proof.mjs';
import { verifyV3PumpCollection } from './v3-collection-proof.mjs';
import { loadFinalizedV3Settlement } from './v3-settlement-proof.mjs';
import { v3AllocationPlan } from './v3-allocation-plan.mjs';
import { dailyBonusWindow } from './daily-bonus.mjs';
import {bonusReferralFields,assertReferralScoring,readBonusReferralTrades} from './daily-bonus-referrals.mjs';
import { completeFinalizedEventReceipt } from './finalized-event-receipt.mjs';
import {assertSolQuotedBonusLaunches} from './daily-bonus-quote-gate.mjs';
import {completeAtomicBonusMarketPrefix} from './daily-bonus-atomic-prefix.mjs';

// A launch can finish its Pump buy before escrow setup exhausts the log budget.
// Keep original event offsets only if the unobserved instructions cannot invoke
// either market program, including through CPI using their account lists.
function completeMarketPrefix(transaction) {
  const logs = transaction.meta.logMessages;
  const message = transaction.transaction.message;
  // A provider may append stray program messages after the truncation marker.
  // Trust only the prefix before that marker, or the structurally incomplete
  // log prefix when no marker exists.
  if (!Array.isArray(logs) || !message?.getAccountKeys) return null;
  const truncated=logs.findIndex(log=>log.startsWith('Log truncated'));
  const prefix=truncated<0?logs:logs.slice(0,truncated);
  const keys = message.getAccountKeys({ accountKeysFromLookups:transaction.meta.loadedAddresses });
  const instructions = message.compiledInstructions;
  let root = -1, lastStart = -1;
  for (const [index, log] of prefix.entries()) {
    const match = /^Program ([1-9A-HJ-NP-Za-km-z]+) invoke \[1\]$/.exec(log);
    if (!match) continue;
    const ix = instructions[++root];
    if (!ix || keys.get(ix.programIdIndex)?.toBase58() !== match[1]) return null;
    lastStart = index;
  }
  if (root < 1) return null;
  let events,remaining=root;
  try{events=successfulEventLogs(prefix);remaining=root+1;}
  catch(error){if(error.reason!=='logs-incomplete')return null;events=successfulEventLogs(prefix.slice(0,lastStart));}
  for (const ix of instructions.slice(remaining)) {
    for (const index of [ix.programIdIndex, ...ix.accountKeyIndexes]) {
      const key = keys.get(index);
      if (!key || key.equals(PUMP_PROGRAM_ID) || key.equals(PUMP_AMM_PROGRAM_ID)) return null;
    }
  }
  return events;
}

export function dailyBonusTradeRows(transaction, reference, mint, pool, decodePoolEvent, quoteMint = NATIVE_MINT) {
  if (!transaction || transaction.meta?.err !== null || transaction.slot !== reference.slot
    || transaction.transaction?.signatures?.[0] !== reference.signature
    || !Number.isSafeInteger(transaction.blockTime) || transaction.blockTime !== reference.blockTime) throw new Error('Daily bonus trade proof is unavailable.');
  const rows = [];
  let events;
  try { events = successfulEventLogs(transaction.meta.logMessages); }
  catch (error) {
    // A full, known migration instruction tree proves zero trading volume even
    // when its logs were truncated. Unknown or incomplete trade proofs still block.
    if (['logs-incomplete','logs-unavailable'].includes(error.reason) && migrationOnlyProof(transaction,mint)) return [];
    events = error.reason === 'logs-incomplete' ? completeMarketPrefix(transaction)||completeAtomicBonusMarketPrefix(transaction,mint) : null;
    if (!events) throw error;
  }
  for (const event of events) {
    const curve = event.program === PUMP_PROGRAM_ID.toBase58();
    const amm = pool && event.program === PUMP_AMM_PROGRAM_ID.toBase58();
    if (!curve && !amm) continue;
    const decoded = curve ? decodePumpTrades([event.log], mint, {anyQuote:!quoteMint.equals(NATIVE_MINT)}) : decodePumpSwapTrades([
      `Program ${event.program} invoke [1]`, event.log, `Program ${event.program} success`], pool, decodePoolEvent,{quoteMint});
    for (const trade of decoded) {
      if (trade.quoteMint && !(quoteMint.equals(NATIVE_MINT)
        ? isSolLikeQuoteMint(new PublicKey(trade.quoteMint))
        : new PublicKey(trade.quoteMint).equals(quoteMint)))
        throw new Error('Daily bonus trade quote differs from the finalized launch.');
      const raw=quoteMint.equals(NATIVE_MINT)?trade.solLamports:trade.quoteAmountRaw;
      if (raw == null || BigInt(raw)<=0n) throw new Error('Daily bonus trade amount is unavailable.');
      rows.push({ signature:reference.signature, logIndex:event.index,
        mint:mint.toBase58(), wallet:new PublicKey(trade.trader).toBase58(),
        blockTime:transaction.blockTime, slot:transaction.slot,
        ...(quoteMint.equals(NATIVE_MINT)?{amountLamports:String(raw)}:{quoteMint:quoteMint.toBase58(),amountRaw:String(raw)}),
        finalized:true });
    }
  }
  return rows;
}

// Reuse the independently verified receipt fallback used by launch protections.
// Only missing logs may be recovered; signature, network and balance evidence
// must still agree before any trading volume enters the daily snapshot.
export async function readDailyBonusTradeRows({ connection, transaction, reference, mint, pool,
  cluster='devnet', quoteMint=NATIVE_MINT, decodePoolEvent, decodeTrade = dailyBonusTradeRows, completeReceipt = completeFinalizedEventReceipt }) {
  try { return await decodeTrade(transaction, reference, mint, pool, decodePoolEvent, quoteMint); }
  catch (error) {
    if (!['logs-incomplete', 'logs-unavailable'].includes(error.reason)) throw error;
    const complete = await completeReceipt({ connection, transaction, signature:reference.signature, cluster });
    return await decodeTrade(complete, reference, mint, pool, decodePoolEvent, quoteMint);
  }
}

export async function readDailyBonusTrades({ connection, launch, window, cluster='devnet', maxPages = 20, pageSize = 100 }) {
  await assertBonusRpc(connection,cluster,{window});
  if(launch.cluster!==cluster)throw Error('Daily bonus launch network differs.');
  const mint = new PublicKey(launch.mint), pool = canonicalPumpPoolPda(mint, NATIVE_MINT);
  const account = await connection.getAccountInfo(pool, 'finalized');
  if (account && !account.owner.equals(PUMP_AMM_PROGRAM_ID)) throw new Error('Daily bonus pool owner mismatch.');
  // Both addresses are deterministic. Current pool existence must not change
  // a completed day's immutable coverage after a later migration (or closure).
  const routes = [bondingCurvePda(mint), pool];
  const coder = getPumpAmmProgram(connection).coder.events;
  const rows = [];
  for (const address of routes) {
    let before, complete = false, previousSlot = Number.MAX_SAFE_INTEGER;
    const seen = new Set();
    for (let page = 0; page < maxPages; page++) {
      const refs = await connection.getSignaturesForAddress(address, { limit:pageSize, ...(before ? { before } : {}) }, 'finalized');
      if (!Array.isArray(refs) || refs.length > pageSize) throw new Error('Daily bonus trade history page is invalid.');
      for (const ref of refs) {
        if (seen.has(ref.signature)) throw new Error('Daily bonus history cursor repeated.');
        seen.add(ref.signature);
        if (!Number.isSafeInteger(ref.slot) || ref.slot < 1 || ref.slot > previousSlot)
          throw new Error('Daily bonus trade history is not in finalized slot order.');
        previousSlot = ref.slot;
        if (ref.confirmationStatus !== 'finalized' || !Number.isSafeInteger(ref.blockTime))
          throw new Error('Daily bonus trade history has an unresolved time or finality gap.');
        if (ref.err || ref.blockTime < window.start || ref.blockTime >= window.end) continue;
        const tx = await connection.getTransaction(ref.signature, { commitment:'finalized', maxSupportedTransactionVersion:1 });
        rows.push(...await readDailyBonusTradeRows({ connection, transaction:tx, reference:ref,
          mint, pool, cluster, decodePoolEvent:coder.decode.bind(coder) }));
      }
      if (refs.length < pageSize || refs.some(row => row.blockTime < window.start)) { complete = true; break; }
      before = refs.at(-1)?.signature;
    }
    if (!complete) throw new Error('Daily bonus trading coverage exceeds the scan limit; finish indexing before snapshot.');
  }
  return { rows, coverage:{ mint:launch.mint, complete:true, routes:routes.length } };
}

export async function readDailyBonusEvidence({ connection, state, programId, day, now, qaMints, cluster='devnet',
  readTrades = readDailyBonusTrades, verifyCollection = verifyV3PumpCollection,
  loadSettlement = loadFinalizedV3Settlement,referralScoring }) {
  assertReferralScoring(referralScoring);
  const window = dailyBonusWindow(day, now);
  await assertBonusRpc(connection,cluster,{window});
  const finalizedSlot = await connection.getSlot('finalized');
  const finalizedTime = await connection.getBlockTime(finalizedSlot);
  if (!Number.isSafeInteger(finalizedTime) || finalizedTime < window.end)
    throw new Error('Wait until the UTC cutoff is finalized on the selected network.');
  const launches = Object.values(state.launches || {}).filter(row => row.onchainVerified === true
    && row.cluster === cluster && row.pumpFeeRoute?.scope === 'per-mint-v3'
    && row.pumpFeeRoute.programId === programId && row.pumpFeeRoute.verified === true
    && (!window.qa || qaMints === '*' || qaMints?.includes(row.mint))
    && Number.isSafeInteger(row.createdTimestamp) && row.createdTimestamp < window.end);
  await assertSolQuotedBonusLaunches({ connection, launches });
  if (launches.length > 200) throw new Error('Daily bonus mint coverage requires a larger reviewed indexer.');
  const byMint = new Map(launches.map(row => [row.mint, row]));
  const candidates = Object.values(state.collections || {}).filter(row => byMint.has(row.mint)
    && row.scope === 'per-mint-v3' && row.cluster === cluster && row.programId === programId
    && row.status === 'collected' && row.onchainVerified === true && row.attribution === 'mint-verified');
  if (candidates.length > 2_000) throw new Error('Daily bonus collection coverage requires a larger reviewed indexer.');
  const collections = [], trades = [], coverage = [];
  for (const row of candidates) {
    const tx = await connection.getTransaction(row.signature, { commitment:'finalized', maxSupportedTransactionVersion:1 });
    if (!tx || !Number.isSafeInteger(tx.blockTime)) throw new Error('Daily bonus collection history is incomplete.');
    if (tx.blockTime < window.start || tx.blockTime >= window.end) continue;
    const launch = byMint.get(row.mint), settled = state.v3Settlements?.[row.signature];
    const collected = await verifyCollection({ transaction:tx, signature:row.signature, programId,
      mint:row.mint, expectedLamports:row.collectedLamports });
    if (!collected || settled?.status !== 'finalized'||!financialRecordNetwork(settled,cluster,{legacyDevnet:true})) throw new Error('Daily bonus requires a verified collection and finalized settlement.');
    const proof = await loadSettlement({ connection, cluster, signature:settled.settlementSignature, programId,
      mint:row.mint, authority:launch.pumpFeeRoute.initialAuthority, creator:launch.creatorWallet,
      claimId:collected.claimId, expectedLamports:row.collectedLamports, split:launch.pumpFeeRoute.protocolSplit });
    if (!proof) throw new Error('Daily bonus settlement proof is unavailable.');
    const plan = v3AllocationPlan({ launch, cluster, settlement:{ ...proof, programId,
      collectionSignature:row.signature, settlementSignature:settled.settlementSignature } });
    if (!Array.isArray(settled.referralUpline)) throw new Error('Daily bonus referral attribution has not been frozen.');
    const referrer = settled.referralUpline[0] || null;
    if (referrer && referrer === launch.creatorWallet) throw new Error('Daily bonus self-referral is invalid.');
    collections.push({ signature:row.signature, settlementSignature:settled.settlementSignature,
      mint:row.mint, creator:launch.creatorWallet, referrer,...bonusReferralFields(settled.referralUpline,launch.creatorWallet,referralScoring), blockTime:tx.blockTime, finalized:true,
      amountLamports:String(collected.expectedLamports), communityLamports:plan.protocol.communityLamports,
      dailyBonusVersion:launch.feeDistribution?.fixedFunded?.communityRewards?.dailyBonus?.version || null });
  }
  for (const launch of launches.sort((a, b) => a.mint.localeCompare(b.mint))) {
    const result = await readTrades({ connection, launch, window, cluster });
    trades.push(...result.rows); coverage.push(result.coverage);
  }
  const app=await readBonusReferralTrades({connection,state,cluster,window,referralScoring});
  return app.complete===false?app:{ collections, trades, coverage,...app };
}
