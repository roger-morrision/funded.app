import {cleanupDailyReceipts} from './reward-rent.mjs';
import {assertBonusNetwork,assertBonusLedgerNetwork,assertBonusSnapshotNetwork} from './daily-bonus-network.mjs';
import {financialProgramAllowed,financialRecordNetwork} from './financial-network.mjs';
import { isDeepStrictEqual } from 'node:util';
import { DAILY_BONUS_POLICY, DAILY_BONUS_PAYOUT_ASSET } from '../config/daily-bonus.js';
import { verifyMintPolicyV3Account } from '../mint-router-v3.js';
import { createAutomaticRewardChain, rewardAddresses } from './automatic-reward-chain.mjs';
import { cycleIntentRecorder } from './guardian-cycle-intents.mjs';
import { buildDailyBonusSnapshot, dailyBonusManifest, latestBonusDay, bonusHash } from './daily-bonus.mjs';
import { createDailyBonusEvidenceIndex } from './daily-bonus-index.mjs';
import { loadFinalizedV3RewardFunding } from './v3-reward-funding-proof.mjs';
import { v3DisbursementId } from './v3-disbursement-id.mjs';
import { loadRowFunding } from './v3-batch-funding.mjs';
import { bonusDashboardHistory, readBonusPool } from './daily-bonus-dashboard.mjs';
import { DEFAULT_BONUS_SCHEDULE, currentBonusStart, publicBonusSchedule, bonusWindow } from './daily-bonus-schedule.mjs';
import {assertBonusSnapshot,appendDailyBonusResidual,bonusAssignmentMatches} from './daily-bonus-reconciliation.mjs';
import {BONUS_EVIDENCE_COVERAGE_VERSION} from './daily-bonus-evidence-version.mjs';
import { payDailyBonusLeaves } from './daily-bonus-payments.mjs';
import {createLiveBonusReader,createLiveUsdBonusReader} from './daily-bonus-live.mjs';
import { plannedRewardPayoutAt } from '../protocol-guard.js';
import {THREE_LEVEL_REFERRAL_SCORING,assertReferralScoring} from './daily-bonus-referrals.mjs';
import {dailyBonusPolicy} from './daily-bonus-policy.mjs';
import {trackProcessOperation} from './process-lifecycle.mjs';
import {requireGenerationBoundaryAdmission} from './devnet-generation-financial-boundary.mjs';
import {requireGenerationDailySources,requireGenerationDailySource,admitGenerationDailyEvidence} from './devnet-generation-daily-boundary.mjs';

export function createDailyBonusService({ store, rewardStore, connection, programId, authority,
  expectedProgramDataSha256, cluster, payoutEnabled = false, readEvidence, readUsdEvidence,
  chainFactory = createAutomaticRewardChain, loadFunding = loadFinalizedV3RewardFunding,
  verifyPolicy = verifyMintPolicyV3Account, now = () => Math.floor(Date.now() / 1000),
  readPool = readBonusPool, poolTimeoutMs = 12_000, schedule = DEFAULT_BONUS_SCHEDULE, eligibilityBasis='settlement-time-v1', scoringBasis='lamports-v1',referralScoring=THREE_LEVEL_REFERRAL_SCORING,generation }) {
  assertReferralScoring(referralScoring);
  if(!['collection-time-v1','settlement-time-v1'].includes(eligibilityBasis))throw new Error('Unknown bonus eligibility basis.');
  if(!['lamports-v1','common-usd-v2'].includes(scoringBasis))throw new Error('Unknown bonus scoring basis.');
  assertBonusNetwork(cluster,{schedule});
  if(!financialProgramAllowed(cluster,programId,expectedProgramDataSha256))throw Error('Daily bonus program requires an independently reviewed release.');
  const readLedger=async(method='read')=>{const state=await (rewardStore[method]?.()||rewardStore.read());assertBonusLedgerNetwork(state,cluster,programId);return state;};
  const chain = chainFactory({ connection, programId, authority, expectedProgramDataSha256, cluster,generation,applicationStore:store,rewardStore,
    recordIntent: typeof rewardStore?.transaction === 'function' ? cycleIntentRecorder(rewardStore) : null });
  const readIndexedEvidence = readEvidence || createDailyBonusEvidenceIndex({ rewardStore,store,generation });
  const sourcesBoundary=(sources,day,operation='fund')=>requireGenerationDailySources({generation,store,rewardStore,sources,operation,intentId:`daily-bonus:${day}`,intent:{day,programId,cluster,sources}});
  let running = false;
  let poolCache, poolRead;
  const poolProofCache=new Map();
  const liveBonus=createLiveBonusReader({connection,programId,now,cluster});
  const liveUsdBonus=createLiveUsdBonusReader({connection,programId,now,cluster,schedule,readEvidence:readUsdEvidence,referralScoring});
  async function dashboard(options) {
    const at = now();
    const sameDay = poolCache?.day === currentBonusStart(at,schedule);
    if (scoringBasis==='common-usd-v2') poolCache={at,day:currentBonusStart(at,schedule),
      value:{status:'awaiting-finalized-common-usd',categoryLamports:null,liveRankings:null}};
    else if (!sameDay || at - poolCache.at >= 30) {
      poolRead ||= trackProcessOperation('daily-bonus-pool-refresh', async () => {
        let value, timer; const controller = new AbortController();
        try {
          value = await Promise.race([
            trackProcessOperation('daily-bonus-pool-read', async () => readPool({ state:await store.read(), connection, programId, cluster, now:at, schedule, signal:controller.signal,proofCache:poolProofCache,referralScoring })),
            new Promise(resolve => { timer = setTimeout(() => {
              controller.abort(); resolve({ status:'unavailable', categoryLamports:null });
            }, poolTimeoutMs); timer.unref(); }),
          ]);
        }
        catch { value = { status:'unavailable', categoryLamports:null }; }
        finally { clearTimeout(timer); }
        poolCache = { at, day:currentBonusStart(at,schedule), value };
      }).finally(() => { poolRead = null; });
      // Same bonus day: answer with the last read and refresh it in the background,
      // so a slow pool RPC (up to poolTimeoutMs) never holds the Home page.
      if (!sameDay) await poolRead;
    }
    const [state, ledger] = await Promise.all([store.read(), readLedger('readBonusSnapshot')]);
    const liveAt = now(), liveStart = currentBonusStart(liveAt,schedule), liveEnd = liveStart + schedule.periodSeconds;
    const live=scoringBasis==='common-usd-v2'?liveUsdBonus(state,liveStart,liveEnd):liveBonus(state,liveStart,liveEnd);
    return { cluster, scoringBasis,referralScoring, serverTime:new Date(liveAt * 1000).toISOString(),
      today:{...live,day:new Date(liveStart*1000).toISOString(),provisional:true,
        creators:scoringBasis==='common-usd-v2'?live.creators:poolCache.day===liveStart?poolCache.value.liveRankings?.creators||null:null,
        referrals:scoringBasis==='common-usd-v2'?live.referrals:poolCache.day===liveStart?poolCache.value.liveRankings?.referrals||null:null},
      schedule:publicBonusSchedule(schedule),
      nextCutoffAt:new Date(liveEnd * 1000).toISOString(),
      poolCheckedAt:new Date(poolCache.at * 1000).toISOString(),
      pool:poolCache.day === liveStart ? poolCache.value : { status:'unavailable', categoryLamports:null },
      ...bonusDashboardHistory(ledger, {...options,cluster}) };
  }
  const ready = async () => {
    requireGenerationBoundaryAdmission(generation);
    if (!(await chain.readiness()).constrainedPayouts) throw new Error('Daily bonus requires the reviewed V3 program and authority.');
  };
  async function evidenceFor(day, prior, { repriceUnused = false } = {}) {
    const window = bonusWindow(day,now());
    if (Boolean(window.qa) !== (schedule.periodSeconds === 300)) throw new Error('Snapshot period does not match the active bonus schedule.');
    if (window.qa && window.cohort !== schedule.cohort) throw new Error('Snapshot belongs to a different QA mint cohort.');
    const basis=prior?.snapshot.eligibilityBasis||(prior?'collection-time-v1':eligibilityBasis);
    // A reviewed, unused QA snapshot may adopt the newly reviewed USD basis.
    // Paid or reserved snapshots retain their original ranking policy.
    if (repriceUnused && (!window.qa || prior?.snapshot.sources.length
      || Object.keys(prior?.payouts || {}).length || scoringBasis !== 'common-usd-v2'))
      throw new Error('Only an unused Devnet QA snapshot can be repriced.');
    const scoring=repriceUnused ? scoringBasis : prior?.snapshot.policy.scoringBasis|| (prior?'lamports-v1':scoringBasis);
    const referrals=prior?prior.snapshot.policy.referralScoring:referralScoring;
    const reader=scoring==='common-usd-v2'?readUsdEvidence:readIndexedEvidence;
    if(!reader)throw new Error('Historical common USD ranking reader is unavailable.');
    const evidence = await reader({ connection, state:await store.read(), programId, cluster, day, now:now(), qaMints:schedule.allMints ? '*' : schedule.mints,eligibilityBasis:basis,referralScoring:referrals });
    if (evidence.complete === false) return evidence;
    const ledger = await readLedger();
    const excluded = evidence.collections
      .filter(row=>ledger.dailyBonusAssignments?.[row.signature] && !(prior && bonusAssignmentMatches(prior,
        prior.snapshot.sources.find(source=>source.collectionSignature===row.signature)||{collectionSignature:row.signature},ledger.dailyBonusAssignments[row.signature])))
      .map(row=>row.signature);
    const traderEligibility=prior && !repriceUnused ? (prior.snapshot.policy.traderEligibility||'all-wallets-v1') : DAILY_BONUS_POLICY.traderEligibility;
    return { ...evidence,eligibilityBasis:basis,scoringBasis:scoring,traderEligibility,referralScoring:referrals, ...((excluded.length||prior?.snapshot.evidence.excludedCollectionSignatures?.length)
      ? { excludedCollectionSignatures:[...new Set([...excluded,...(prior?.snapshot.evidence.excludedCollectionSignatures||[])])] } : {}) };
  }
  async function capture(day = latestBonusDay(now(),schedule)) {
    await ready();
    const prior = (await readLedger()).dailyBonusSnapshots?.[day];
    if(prior){assertBonusSnapshot(prior.snapshot);await sourcesBoundary(prior.snapshot.sources,day);}
    const evidence = await evidenceFor(day,prior);
    if (evidence.complete === false) {
      const progress = { status:'indexing', day, reason:evidence.reason, progress:evidence.progress,
        checkedAt:new Date(now() * 1000).toISOString() };
      await rewardStore.transaction(state => { state.dailyBonusProgress ||= {}; state.dailyBonusProgress[day] = progress; });
      return progress;
    }
    const generationEvidence=await admitGenerationDailyEvidence({generation,store,rewardStore,evidence,intentId:`daily-bonus:${day}:capture`});
    const snapshot = buildDailyBonusSnapshot({ day, ...evidence, cluster, programId, now:now(),generation:requireGenerationBoundaryAdmission(generation),generationEvidence });
    const result = await rewardStore.transaction(state => {
      state.dailyBonusSnapshots ||= {};
      const prior = state.dailyBonusSnapshots[day];
      if (state.dailyBonusProgress) delete state.dailyBonusProgress[day];
      if (prior && !isDeepStrictEqual(prior.snapshot, snapshot)
        && !(prior.snapshot.reconciliation && isDeepStrictEqual(prior.snapshot.evidence,snapshot.evidence))) {
        prior.status = 'reconciliation-required';
        prior.reason = 'Finalized evidence changed after the immutable daily snapshot.';
        return null;
      }
      if (prior) { prior.evidenceCoverageVersion = BONUS_EVIDENCE_COVERAGE_VERSION; return structuredClone(prior); }
      return state.dailyBonusSnapshots[day] = { snapshot, status:'snapshotted',
        evidenceCoverageVersion:BONUS_EVIDENCE_COVERAGE_VERSION, createdAt:new Date(now() * 1000).toISOString(), payouts:{} };
    });
    if (!result) throw new Error('Daily bonus evidence changed; reconcile before further payouts.');
    return result;
  }
  async function execute(day = latestBonusDay(now(),schedule)) {
    if (!payoutEnabled) throw new Error('Daily bonus payouts are not activated.');
    if (running) throw new Error('A daily bonus execution is already running.');
    running = true;
    try {
      await ready();
      const record = (await readLedger()).dailyBonusSnapshots?.[day] || await capture(day);
      if (record.status === 'indexing') return await status();
      if (record.status === 'reconciliation-required') throw new Error(record.reason);
      const { snapshot } = record;
      assertBonusSnapshotNetwork(snapshot,cluster,programId);
      const window = bonusWindow(day,now());
      if (snapshot.day !== day || snapshot.start !== window.start || snapshot.end !== window.end) throw new Error('Daily bonus requires a completed verified window.');
      const { hash, ...frozen } = snapshot;
      if (snapshot.version !== 1 || hash !== bonusHash(frozen)) throw new Error('Saved daily bonus snapshot evidence changed.');
      await sourcesBoundary(snapshot.sources,day,'payout');
      // A legacy QA window can overlap a paid daily window. Preserve the
      // original assignment and stop retrying this immutable conflicting row.
      await rewardStore.transaction(state => {
        const row=state.dailyBonusSnapshots[day];
        if(row.snapshot.hash!==snapshot.hash)throw new Error('The daily bonus snapshot changed.');
        const conflicts=snapshot.sources.filter(source=>state.dailyBonusAssignments?.[source.collectionSignature]
          && !bonusAssignmentMatches(row,source,state.dailyBonusAssignments[source.collectionSignature]));
        if(conflicts.length){
          row.status='reconciliation-required';
          row.reason='Daily bonus source was already assigned to another snapshot; retain the original assignment and reconcile this overlapping window.';
        }
      });
      const checked=(await readLedger()).dailyBonusSnapshots[day];
      if(checked.status==='reconciliation-required')throw new Error(checked.reason);
      await cleanupDailyReceipts({rewardStore,readLedger,chain,cluster});
      for (const source of snapshot.sources) {
        const prior = (await readLedger()).dailyBonusSnapshots[day].payouts[source.collectionSignature];
        if(prior?.status==='paid')continue;
        const manifest = dailyBonusManifest(snapshot, source);
        if (!manifest) continue;
        if (manifest.asset !== DAILY_BONUS_PAYOUT_ASSET) throw new Error('Daily bonus payout must be SOL.');
        const app = await store.read(), launch = app.launches?.[source.mint];
        const funded = app.v3CommunityFunding?.[source.collectionSignature];
        if (funded?.status !== 'finalized') continue;
        const vault = rewardAddresses({ programId, authority:authority.publicKey, mint:source.mint }).vault.toBase58();
        if (!financialRecordNetwork(funded,cluster,{legacyDevnet:true})||!financialRecordNetwork(launch,cluster)
          ||funded.balanceDeltaVerified !== true || funded.amount !== source.amountLamports
          || funded.mint !== source.mint || funded.recipient !== vault
          || launch?.feeDistribution?.fixedFunded?.communityRewards?.dailyBonus?.version !== 1)
          throw new Error('Daily bonus source conflicts with its finalized community funding.');
        if (manifest.leaves.some(row => row.recipient === vault)) throw new Error('The reward vault cannot receive a daily bonus.');
        const policy = await verifyPolicy({ connection, programId, mint:source.mint,
          creator:launch.creatorWallet, initialAuthority:launch.pumpFeeRoute.initialAuthority,
          split:launch.pumpFeeRoute.protocolSplit });
        if (!policy.verified) throw new Error('Daily bonus source mint policy is not verified.');
        const proof = await loadRowFunding(loadFunding, funded, { connection, cluster, signature:funded.signature, programId, mint:source.mint,
          authority:authority.publicKey, creator:launch.creatorWallet,
          initialAuthority:launch.pumpFeeRoute.initialAuthority,
          withdrawalId:v3DisbursementId('community', source.settlementSignature),
          category:5, amount:source.amountLamports, recipient:vault,
          split:launch.pumpFeeRoute.protocolSplit, protectedPolicy:policy.protectedPolicy === true,
          beneficiary:7, holderAmount:0n }, source.collectionSignature);
        if (!proof || proof.balanceDeltaVerified !== true || proof.signature !== funded.signature
          || proof.mint !== source.mint || proof.category !== 5
          || proof.amount !== source.amountLamports || proof.recipient !== vault)
          throw new Error('Daily bonus source lacks exact finalized community funding proof.');
        // Mainnet cycles must leave the guardian review delay; the chosen time is saved with the payout.
        const plan = { cluster, mint:source.mint, cutoffAt:snapshot.end, payoutAt:plannedRewardPayoutAt(cluster, snapshot.end), manifest };
        await rewardStore.transaction(state => {
          state.dailyBonusAssignments ||= {};
          const assigned = state.dailyBonusAssignments[source.collectionSignature];
          const row = state.dailyBonusSnapshots[day];
          if (assigned && !bonusAssignmentMatches(row,source,assigned)) throw new Error('Daily bonus source was already assigned to another snapshot.');
          state.dailyBonusAssignments[source.collectionSignature] = assigned || snapshot.hash;
          if (row.status === 'reconciliation-required' || row.snapshot.hash !== snapshot.hash)
            throw new Error(row.reason || 'The reviewed daily bonus snapshot changed.');
          const saved = row.payouts[source.collectionSignature];
          if (saved && !isDeepStrictEqual(saved.manifest, manifest)) throw new Error('Daily bonus payout manifest is immutable.');
          if (saved?.payoutAt) plan.payoutAt = saved.payoutAt;
          row.payouts[source.collectionSignature] ||= { manifest, status:'prepared', payments:{}, fundingSignature:funded.signature,
            ...(plan.payoutAt !== snapshot.end ? { payoutAt:plan.payoutAt } : {}) };
        });
        const generationPermit=await requireGenerationDailySource({generation,store,rewardStore,mint:source.mint,operation:'reward-cycle',intentId:`daily-bonus:${day}:${source.collectionSignature}:cycle`,intent:plan});
        const cycle = await chain.ensureCycle(plan,{bitmap:cluster==='devnet',generationPermit});
        plan.cycle=cycle.address;plan.receiptMode=cycle.receiptMode;
        await rewardStore.transaction(state => Object.assign(state.dailyBonusSnapshots[day].payouts[source.collectionSignature],
          { status:'distributing', cycle:cycle.address,receiptMode:cycle.receiptMode, ...(cycle.signature ? { cycleSignature:cycle.signature } : {}) }));
        await payDailyBonusLeaves({ chain, plan, readLedger, rewardStore,store,generation, day, source, snapshot, cluster, now });
        await rewardStore.transaction(state => {
          const row=state.dailyBonusSnapshots[day].payouts[source.collectionSignature];
          row.status=manifest.leaves.every(leaf=>row.payments[leaf.recipient]?.finalized===true
            &&row.payments[leaf.recipient]?.balanceDeltaVerified===true)?'paid':'awaiting-recipient-funding';
        });
      }
      return await status();
    } finally { running = false; }
  }
  async function status() {
    const state = await readLedger('readBonusSnapshot');
    const app=await store.read();
    const pendingSettlementSources=Object.values(app.collections||{}).filter(row=>row.scope==='per-mint-v3'
      &&row.cluster===cluster&&row.programId===programId&&row.status==='collected'
      &&app.launches?.[row.mint]?.feeDistribution?.fixedFunded?.communityRewards?.dailyBonus?.version===1
      &&app.v3Settlements?.[row.signature]?.status!=='finalized')
      .map(row=>({mint:row.mint,collectionSignature:row.signature,status:'not-eligible',reason:'Awaiting a matching finalized settlement; no bonus window assigned.'}));
    return { cluster, policy:structuredClone(dailyBonusPolicy({eligibilityBasis,scoringBasis,referralScoring,qa:schedule.periodSeconds===300})),
      eligibilityBasis, scoringBasis, referralScoring, schedule:publicBonusSchedule(schedule), payoutEnabled,
      pendingSettlementSources,
      indexing:Object.values(state.dailyBonusProgress || {}).sort((a,b) => a.day.localeCompare(b.day)), nextCutoffAt:
      new Date((currentBonusStart(now(),schedule) + schedule.periodSeconds) * 1000).toISOString(),
      snapshots:Object.values(state.dailyBonusSnapshots || {}).sort((a, b) => b.snapshot.start - a.snapshot.start)
        .slice(0, 30).map(({ snapshot, status:state, reason, payouts }) => ({ day:snapshot.day,cluster,
          ineligibleMints:snapshot.evidence.coverage.filter(row=>row.eligible===false)
            .map(row=>({mint:row.mint,reason:row.reason})),
          eligibilityBasis:snapshot.eligibilityBasis||'collection-time-v1',reconciliation:snapshot.reconciliation||null,
          policy:structuredClone(snapshot.policy??null),traderEligibility:snapshot.policy?.traderEligibility||'all-wallets-v1',
          cutoffAt:new Date(snapshot.end * 1000).toISOString(), hash:snapshot.hash, status:state, reason,
          rankings:snapshot.rankings, allocatedLamports:String(snapshot.sources.reduce((sum, row) => sum + BigInt(row.amountLamports), 0n)),
          retainedLamports:String(snapshot.sources.reduce((sum, row) => sum + BigInt(row.retainedLamports), 0n)),
          sources:snapshot.sources.map(source => ({ mint:source.mint, collectionSignature:source.collectionSignature,
            status:payouts[source.collectionSignature]?.status || (source.allocations.length ? 'awaiting-verified-community-funding' : 'no-eligible-winners'),
            payments:payouts[source.collectionSignature]?.payments || {} })) })) };
  }
  async function reviewReconciliation(day, expectedHash) {
    if (!/^[a-f0-9]{64}$/.test(String(expectedHash))) throw new Error('The reviewed snapshot hash is required.');
    await ready();
    const prior = (await readLedger()).dailyBonusSnapshots?.[day];
    if (!prior || prior.snapshot.hash !== expectedHash) throw new Error('The selected snapshot changed; review its current hash.');
    const { hash, ...frozen } = prior.snapshot;
    if (hash !== bonusHash(frozen)) throw new Error('Saved daily bonus snapshot evidence changed.');
    let reserved=Object.keys(prior.payouts || {}).length>0;
    const repriceUnused=cluster==='devnet' && prior.snapshot.qa===true
      && scoringBasis==='common-usd-v2' && prior.snapshot.policy.scoringBasis!=='common-usd-v2'
      && prior.snapshot.sources.length===0 && !reserved;
    const evidence = await evidenceFor(day,prior,{repriceUnused});
    if (evidence.complete === false) throw new Error(evidence.reason);
    await sourcesBoundary(prior.snapshot.sources,day);
    const generationEvidence=await admitGenerationDailyEvidence({generation,store,rewardStore,evidence,intentId:`daily-bonus:${day}:reconcile`});
    const rebuilt = buildDailyBonusSnapshot({ day, ...evidence, cluster, programId, now:now(),generation:requireGenerationBoundaryAdmission(generation),generationEvidence });
    for (const source of prior.snapshot.sources) {
      const manifest = dailyBonusManifest(prior.snapshot, source);
      if (!manifest) continue;
      const payout=prior.payouts?.[source.collectionSignature];
      if(payout&&!isDeepStrictEqual(payout.manifest,manifest))throw new Error('The prepared bonus manifest differs from its frozen source.');
      for(const [recipient,payment] of Object.entries(payout?.payments||{})){
        const leaf=manifest.leaves.find(row=>row.recipient===recipient);
        if(!leaf||payment.amount!==leaf.amount||!chain.inspectLeaf)throw new Error('Finalized paid bonus proof is required for reconciliation.');
        const proof=await chain.inspectLeaf({cluster,mint:source.mint,cutoffAt:prior.snapshot.end,payoutAt:payout?.payoutAt??prior.snapshot.end,manifest,payments:payout?.payments},leaf);
        if(!proof?.finalized||proof.amount!==payment.amount||proof.payment!==payment.payment
          ||proof.amountReceived!==payment.amountReceived)throw new Error('Finalized paid bonus proof conflicts with its recorded receipt.');
      }
      const cycle = rewardAddresses({ programId, authority:authority.publicKey, mint:source.mint,
        cycleId:manifest.cycleId }).cycle;
      if (await connection.getAccountInfo(cycle, 'finalized')) reserved=true;
    }
    const next=reserved?appendDailyBonusResidual(prior.snapshot,rebuilt):rebuilt;
    for(const source of next.sources.filter(source=>!prior.snapshot.sources.some(row=>row.collectionSignature===source.collectionSignature))){
      const manifest=dailyBonusManifest(next,source);
      if(manifest&&await connection.getAccountInfo(rewardAddresses({programId,authority:authority.publicKey,mint:source.mint,cycleId:manifest.cycleId}).cycle,'finalized'))
        throw new Error('An added bonus source already has an on-chain cycle.');
    }
    return { prior, next, reserved };
  }
  async function reconcile(day, { expectedHash, expectedNewHash, reason, actor = 'authorized-operator' } = {}) {
    if (!/^[a-f0-9]{64}$/.test(String(expectedNewHash)) || typeof reason !== 'string' || reason.trim().length < 10)
      throw new Error('Reconciliation requires the reviewed replacement hash and an audit reason.');
    const { prior, next, reserved } = await reviewReconciliation(day, expectedHash);
    if (next.hash !== expectedNewHash) throw new Error('Replacement evidence changed after review; review it again.');
    await sourcesBoundary(next.sources,day);
    await rewardStore.transaction(state => {
      const row = state.dailyBonusSnapshots?.[day];
      if (!isDeepStrictEqual(row,prior)
        || next.sources.some(source => state.dailyBonusAssignments?.[source.collectionSignature]
          && !bonusAssignmentMatches(row,source,state.dailyBonusAssignments[source.collectionSignature])))
        throw new Error('Daily bonus reconciliation conflicts with reserved or changed evidence.');
      row.revisions ||= [];
      row.revisions.push({ snapshot:row.snapshot, mode:reserved?'append-only-frozen-rankings-v1':'replace-unused-v1',reason:reason.trim().slice(0,500), actor,
        replacedAt:new Date(now() * 1000).toISOString() });
      row.snapshot = next; row.status = 'snapshotted'; row.evidenceCoverageVersion = BONUS_EVIDENCE_COVERAGE_VERSION; delete row.reason;
    });
    return await status();
  }
  return { capture, execute, status, reconcile, dashboard,
    async review(day, expectedHash) {
      const { prior, next, reserved } = await reviewReconciliation(day, expectedHash);
      return { day, expectedHash:prior.snapshot.hash, expectedNewHash:next.hash,
        mode:reserved?'append-only-frozen-rankings-v1':'replace-unused-v1',
        rankings:next.rankings, sources:next.sources.length,
        sourceSignatures:next.sources.map(source=>source.collectionSignature),
        previousSources:prior.snapshot.sources.length };
    } };
}
