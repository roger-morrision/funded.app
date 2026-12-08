import { DAILY_BONUS_POLICY as POLICY } from '../config/daily-bonus.js';
import { splitBonusLamports, bonusHash } from './daily-bonus.mjs';
import { dailyBonusPayments } from '../src/features/fees/daily-bonus-payments.js';
import {assertBonusRpc} from './daily-bonus-network.mjs';
import {financialRecordNetwork} from './financial-network.mjs';
import { verifyV3PumpCollection } from './v3-collection-proof.mjs';
import { loadFinalizedV3Settlement } from './v3-settlement-proof.mjs';
import { DEFAULT_BONUS_SCHEDULE, currentBonusStart, bonusWindowKey } from './daily-bonus-schedule.mjs';
import {rankLiveBonus} from './daily-bonus-live.mjs';
import {assertSolQuotedBonusLaunches} from './daily-bonus-quote-gate.mjs';
import {bonusReferralUpline,assertReferralScoring,readBonusReferralTrades} from './daily-bonus-referrals.mjs';

const integer = value => /^(0|[1-9]\d*)$/.test(String(value)) ? BigInt(value) : null;
const categories = POLICY.categories;

// Reproduce the immutable source allocation, including lamport rounding.
export function bonusSourceAwards(snapshot, source, wallet) {
  const budget = integer(source.amountLamports);
  if (budget == null) return null;
  const groups = splitBonusLamports(budget, POLICY.categoryWeights);
  return categories.map((category, index) => {
    const winner = snapshot.rankings?.[category]?.find(row => row.wallet === wallet);
    return winner && [1, 2, 3].includes(winner.rank)
      ? splitBonusLamports(groups[index], POLICY.rankPercents)[winner.rank - 1] : 0n;
  });
}

function attributeNet(net, weights) {
  const total = weights.reduce((a, b) => a + b, 0n);
  if (!total) return null;
  const values = weights.map(weight => net * weight / total);
  let dust = net - values.reduce((a, b) => a + b, 0n);
  const order = weights.map((weight, index) => ({ index, remainder:net * weight % total }))
    .sort((a, b) => a.remainder === b.remainder ? a.index - b.index : a.remainder > b.remainder ? -1 : 1);
  for (const row of order) if (dust-- > 0n) values[row.index]++;
  return values;
}

export function bonusDashboardHistory(ledger, { category = 'all', page = 1, pageSize = 20, cluster='devnet' } = {}) {
  if (!['all', ...categories].includes(category)) throw new Error('Unknown bonus category.');
  page = Math.max(1, Number.isSafeInteger(page) ? page : 1);
  pageSize = Math.min(50, Math.max(1, Number.isSafeInteger(pageSize) ? pageSize : 20));
  const aliases = new Map(), sources = []; let unavailableSnapshots = 0;
  for (const row of Object.values(ledger.dailyBonusSnapshots || {})) {
    const snapshot = row.snapshot;
    if (!snapshot || snapshot.version !== 1 || snapshot.policy?.version !== 1) { unavailableSnapshots++; continue; }
    const { hash, ...frozen } = snapshot;
    if (hash !== bonusHash(frozen)) { unavailableSnapshots++; continue; }
    for (const source of snapshot.sources || []) {
      const payments = row.payouts?.[source.collectionSignature]?.payments || {};
      sources.push({ payments, snapshotDay:snapshot.day });
      for (const [wallet, payment] of Object.entries(payments)) {
        const context = { snapshot, source, wallet, payment };
        for (const key of [payment.signature && `tx:${wallet}:${payment.signature}`, payment.payment && `account:${wallet}:${payment.payment}`].filter(Boolean)) {
          if (!aliases.has(key)) aliases.set(key, []);
          aliases.get(key).push(context);
        }
      }
    }
  }
  const totals = Object.fromEntries(categories.map(key => [key, new Map()]));
  const history = []; let unavailableReceipts = 0;
  for (const [wallet, result] of dailyBonusPayments({ sources,cluster })) {
    for (const receipt of result.receipts) {
      const matching = [...new Set([...(aliases.get(`tx:${wallet}:${receipt.signature}`) || []),
        ...(aliases.get(`account:${wallet}:${receipt.paymentAccount}`) || [])])];
      const fingerprints = new Set(matching.map(row => bonusHash({ day:row.snapshot.day,
        source:row.source.collectionSignature, amount:row.payment.amount,
        awards:bonusSourceAwards(row.snapshot, row.source, wallet)?.map(String) })));
      const context = matching[0], weights = context && bonusSourceAwards(context.snapshot, context.source, wallet);
      const gross = integer(context?.payment.amount);
      const savedAllocation = context?.source.allocations?.find(row => row.recipient === wallet);
      const attributable = fingerprints.size === 1 && weights && gross != null && integer(savedAllocation?.amount) === gross
        && weights.reduce((a, b) => a + b, 0n) === gross && receipt.receivedLamports != null;
      const amounts = attributable ? attributeNet(receipt.receivedLamports, weights) : null;
      if (!amounts) unavailableReceipts++;
      const awards = amounts ? Object.fromEntries(categories.map((key, index) => [key, String(amounts[index])])) : null;
      if (amounts) categories.forEach((key, index) => {
        if (!amounts[index]) return;
        const current = totals[key].get(wallet) || { wallet, receivedLamports:0n, payments:0 };
        current.receivedLamports += amounts[index]; current.payments++;
        totals[key].set(wallet, current);
      });
      history.push({ wallet, day:receipt.day, paidAt:receipt.paidAt, signature:receipt.signature,
        paymentAccount:receipt.paymentAccount, href:receipt.href,
        receivedLamports:receipt.receivedLamports == null ? null : String(receipt.receivedLamports),
        categoryLamports:awards, attribution:amounts ? 'proportional-net' : 'unavailable' });
    }
  }
  history.sort((a, b) => String(b.paidAt || b.day).localeCompare(String(a.paidAt || a.day))
    || String(a.signature || a.paymentAccount).localeCompare(String(b.signature || b.paymentAccount)));
  const filtered = category === 'all' ? history : history.filter(row => row.categoryLamports && BigInt(row.categoryLamports[category]) > 0n);
  const pages = Math.max(1, Math.ceil(filtered.length / pageSize)); page = Math.min(page, pages);
  return { scope:'all-recorded-snapshots', snapshots:Object.keys(ledger.dailyBonusSnapshots || {}).length,
    unavailableReceipts, unavailableSnapshots, totalPayments:history.length,
    leaders:Object.fromEntries(categories.map(key => [key, [...totals[key].values()]
      .sort((a, b) => a.receivedLamports === b.receivedLamports ? a.wallet.localeCompare(b.wallet) : a.receivedLamports > b.receivedLamports ? -1 : 1)
      .slice(0, 10).map(row => ({ ...row, receivedLamports:String(row.receivedLamports) }))])),
    history:{ category, page, pages, total:filtered.length, rows:filtered.slice((page - 1) * pageSize, page * pageSize) } };
}

// Read only finalized indexed collections under a saved Daily bonus policy.
// This pool is an allocation, not a vault balance or a payment promise.
export async function readBonusPool({ state, connection, programId, now, signal, cluster='devnet', schedule = DEFAULT_BONUS_SCHEDULE, proofCache=new Map(),
  verifyCollection = verifyV3PumpCollection, loadSettlement = loadFinalizedV3Settlement,referralScoring }) {
  assertReferralScoring(referralScoring);
  const start = currentBonusStart(now,schedule);
  signal?.throwIfAborted();
  await assertBonusRpc(connection,cluster,{schedule});
  const launches=Object.values(state.launches||{}).filter(row=>row.onchainVerified===true
    &&row.cluster===cluster&&row.pumpFeeRoute?.scope==='per-mint-v3'
    &&row.pumpFeeRoute.programId===programId&&row.pumpFeeRoute.verified===true
    &&(!schedule.mints||schedule.mints.includes(row.mint))
    &&Number.isSafeInteger(row.createdTimestamp)&&row.createdTimestamp<start+schedule.periodSeconds);
  try{await assertSolQuotedBonusLaunches({connection,launches});}
  catch(error){
    if(error.code==='BONUS_PAIRED_PRICE_UNAVAILABLE')return {status:'blocked',reason:error.message,categoryLamports:null,liveRankings:null};
    throw error;
  }
  signal?.throwIfAborted();
  const candidates = Object.values(state.collections || {}).filter(row => {
    const launch = state.launches?.[row.mint], settled = state.v3Settlements?.[row.signature];
    return row.scope === 'per-mint-v3' && row.cluster === cluster && row.programId === programId
      && row.status === 'collected' && row.onchainVerified === true && row.attribution === 'mint-verified'
      && launch?.onchainVerified === true && launch.cluster === cluster
      && (!schedule.mints || schedule.mints.includes(row.mint))
      && launch.pumpFeeRoute?.programId === programId && launch.pumpFeeRoute?.verified === true
      && launch.feeDistribution?.fixedFunded?.communityRewards?.dailyBonus?.version === 1
      && settled?.status === 'finalized'
      // These are already-finalized app records, used only to narrow a provisional
      // preview. Financial snapshots independently scan the complete chain window.
      && (!Number.isSafeInteger(settled.blockTime)||settled.blockTime>=start&&settled.blockTime<start+schedule.periodSeconds);
  });
  if (candidates.length > 2000) throw new Error('Bonus pool coverage requires a larger reviewed indexer.');
  const seen = new Set(), values = categories.map(() => 0n),creators=[],referrals=[]; let collections = 0;
  // Sequential bounded reads avoid overwhelming the shared RPC.
  for (const row of candidates) {
    signal?.throwIfAborted();
    if (seen.has(row.signature)) continue; seen.add(row.signature);
    const launch = state.launches[row.mint], settled = state.v3Settlements[row.signature];
    if(!financialRecordNetwork(settled,cluster,{legacyDevnet:true}))throw new Error('Bonus settlement belongs to another network.');
    if(!/^[a-f0-9]{64}$/.test(String(row.claimId||'')))throw new Error('Bonus source claim identity is unavailable.');
    const key=bonusHash({cluster,programId,row,settled,launch,...(referralScoring?{referralScoring}:{})});
    let verified=proofCache.get(key);
    if(!verified){
      const proof = await loadSettlement({ connection, cluster, signature:settled.settlementSignature, programId,
        mint:row.mint, authority:launch.pumpFeeRoute.initialAuthority, creator:launch.creatorWallet,
        claimId:Buffer.from(row.claimId,'hex'), expectedLamports:row.collectedLamports, split:launch.pumpFeeRoute.protocolSplit });
      if (!proof || integer(proof.categoryLamports?.[5]) == null) throw new Error('Bonus settlement proof is unavailable.');
      if(!Number.isSafeInteger(proof.blockTime))throw new Error('Bonus settlement time is unavailable.');
      if(proof.blockTime<start||proof.blockTime>=start+schedule.periodSeconds||proof.blockTime>now)continue;
      const tx = await connection.getTransaction(row.signature, { commitment:'finalized', maxSupportedTransactionVersion:1 });
      signal?.throwIfAborted();
      if (!tx || !Number.isSafeInteger(tx.blockTime)||tx.blockTime>proof.blockTime) throw new Error('Bonus collection proof is unavailable.');
      const collected = await verifyCollection({ transaction:tx, signature:row.signature, programId,
        mint:row.mint, expectedLamports:row.collectedLamports });
      if (!collected||Buffer.from(collected.claimId).toString('hex')!==row.claimId) throw new Error('Bonus collection proof is unavailable.');
      verified={blockTime:proof.blockTime,amountLamports:String(collected.expectedLamports),communityLamports:String(proof.categoryLamports[5])};
      if(proofCache.size>=2000)proofCache.delete(proofCache.keys().next().value);
      proofCache.set(key,verified);
    }
    if(verified.blockTime<start||verified.blockTime>=start+schedule.periodSeconds||verified.blockTime>now)continue;
    creators.push([launch.creatorWallet,verified.amountLamports]);
    if(referralScoring){for(const recipient of bonusReferralUpline(settled.referralUpline,launch.creatorWallet))if(recipient)referrals.push([recipient,verified.amountLamports]);}
    else if(settled.referralUpline?.[0])referrals.push([settled.referralUpline[0],verified.amountLamports]);
    const shares = splitBonusLamports(BigInt(verified.communityLamports), POLICY.categoryWeights);
    shares.forEach((value, index) => { values[index] += value; }); collections++;
  }
  const app=await readBonusReferralTrades({connection,state,cluster,window:{start,end:Math.min(now+1,start+schedule.periodSeconds)},
    mints:new Set(launches.map(row=>row.mint)),referralScoring,signal});
  if(app.complete===false)return {status:'awaiting-finalized-app-fees',reason:app.reason,categoryLamports:null,liveRankings:null};
  for(const row of app.referralTrades||[])for(const recipient of row.referralUpline)if(recipient)referrals.push([recipient,row.amountLamports]);
  return { status:'verified-indexed-settlements', day:bonusWindowKey(start,schedule),
    collections,liveRankings:{creators:rankLiveBonus(creators),referrals:rankLiveBonus(referrals)},
    categoryLamports:Object.fromEntries(categories.map((key, index) => [key, String(values[index])])) };
}
