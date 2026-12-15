import {assertBonusNetwork,assertBonusLedgerNetwork} from './daily-bonus-network.mjs';
import { DEFAULT_BONUS_SCHEDULE, currentBonusStart, bonusWindowKey, bonusWindow } from './daily-bonus-schedule.mjs';
import {BONUS_EVIDENCE_COVERAGE_VERSION} from './daily-bonus-evidence-version.mjs';
import {requireGenerationBoundaryAdmission} from './devnet-generation-financial-boundary.mjs';
import {requireGenerationDailySources} from './devnet-generation-daily-boundary.mjs';
export function dailyBonusWork(input) {
 const generation=requireGenerationBoundaryAdmission(input.generation);
 if(!generation)return work(input);
 return (async()=>{
  const sources=[...Object.values(input.app.launches||{}).filter(row=>row.cluster===(input.cluster||'devnet')&&row.onchainVerified===true&&row.feeDistribution?.fixedFunded?.communityRewards?.dailyBonus?.version===1),
   ...Object.values(input.ledger.dailyBonusSnapshots||{}).filter(row=>row.status==='snapshotted').flatMap(row=>row.snapshot.sources)];
  await requireGenerationDailySources({generation,store:input.store,rewardStore:input.rewardStore,sources,operation:'fund',intentId:'daily-bonus:queue',intent:{now:input.now}});
  return work(input);
 })();
}
function work({ app, ledger, now, cluster='devnet', programId, limit = 3, schedule = DEFAULT_BONUS_SCHEDULE }) {
  assertBonusNetwork(cluster,{schedule});assertBonusLedgerNetwork(ledger,cluster,programId);
  const timestamps = Object.values(app.launches || {}).filter(row => row.cluster === cluster
    && row.onchainVerified === true && row.feeDistribution?.fixedFunded?.communityRewards?.dailyBonus?.version === 1
    && (!schedule.mints || schedule.mints.includes(row.mint))
    && Number.isSafeInteger(row.createdTimestamp) && row.createdTimestamp > 0).map(row => row.createdTimestamp);
  const snapshots = ledger.dailyBonusSnapshots || {}, period = schedule.periodSeconds;
  // Devnet five-minute QA windows cover only the last two hours; older coins
  // would otherwise backfill thousands of windows.
  // Launch discovery controls only new windows. Retained unpaid snapshots must
  // still enter normal proof/recovery work after launch archival or restart.
  const launched = currentBonusStart(timestamps.length ? Math.min(...timestamps) : now,schedule);
  const first = period === 300 ? Math.max(launched, currentBonusStart(now,schedule) - 24 * period) : launched;
  const missing = [];
  for (let time = first; time < currentBonusStart(now,schedule); time += period) {
    const day = bonusWindowKey(time,schedule);
    const row = snapshots[day];
    if (!row || row.evidenceCoverageVersion !== BONUS_EVIDENCE_COVERAGE_VERSION && row.status !== 'reconciliation-required') missing.push(day);
  }
  const pending = Object.entries(snapshots).filter(([day,row]) => {
    try { bonusWindow(day,now); } catch { return false; }
    return (period === 300 ? day.startsWith('qa5m:') && row.snapshot.cohort === schedule.cohort : !day.startsWith('qa5m:')) && row.status === 'snapshotted'
      && row.snapshot.sources.some(source => source.allocations.length && row.payouts?.[source.collectionSignature]?.status !== 'paid');
  }).map(([day])=>day).sort();
  const cursor = ledger.dailyBonusWorkCursor;
  const ordered = cursor ? [...pending.filter(day => day > cursor), ...pending.filter(day => day <= cursor)] : pending;
  const captureCursor = ledger.dailyBonusCaptureCursor;
  const missingOrder = captureCursor ? [...missing.filter(day => day > captureCursor), ...missing.filter(day => day <= captureCursor)] : missing;
  return { missing:missingOrder.slice(0,limit), pending:ordered.slice(0,limit), eligible:timestamps.length>0||pending.length>0 };
}
