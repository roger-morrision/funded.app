import {expectedCreatorRewardAmount} from '../v3-reward-funding-records.mjs';
import {trackProcessOperation} from '../process-lifecycle.mjs';
import { Connection, PublicKey } from '@solana/web3.js';
import { v3AutomaticRewardStatus,v3CommunityExecutionHistory } from '../v3-automatic-status.mjs';
import { jackpotPreview } from '../jackpot-model.mjs';
import { v3RewardExperience } from '../v3-reward-experience.mjs';
import { readV3BuybackDashboard } from '../v3-buyback-dashboard.mjs';
import { createBuybackHistoryReader } from '../buyback-history-cache.mjs';
import { buybackTriggerLamports } from '../devnet-qa-minimums.mjs';
import { v3BuybackNextOrder, v3BuybackSourceSpent, verifiedV3BuybackOrder } from '../v3-buyback-orders.mjs';
import { onchainBuybackSource } from '../v3-buyback-cycle.mjs';
import { v3BuybackPendingStatus, shouldAttemptV3Buyback,buybackOrderSizeSummary,
  MIN_V3_BUYBACK_ORDER_LAMPORTS } from '../v3-buyback-worker-policy.mjs';
import { workerHeartbeatHealth } from '../worker-readiness.mjs';
import {buybackPriceService,priceSignerActivated} from '../buyback-price-signer.mjs';
import {aggregatePendingBuybacks} from '../v3-buyback-aggregate.mjs';
import {buybackExecutionPolicy,buybackAgeEligible} from '../v3-buyback-execution-policy.mjs';
import {allocationAuditHash} from '../allocation-audit-hash.mjs';
import { createProductInsightsRoutes } from './product-insights.mjs';
import { createReadCache } from '../read-cache.mjs';
import { xClaimScheduleId, xClaimPayoutExpectation } from '../v3-x-claim-batch.mjs';

function pendingV3Buybacks(state, programId) {
  if (!programId) return [];
  return Object.values(state.v3Settlements || {}).flatMap(row => {
    const launch = state.launches?.[row.mint];
    const collection = state.collections?.[row.collectionSignature];
    const lamports = String(row.allocationPlan?.protocol?.buybackLamports || '0');
    if (row.status !== 'finalized' || !/^[1-9]\d*$/.test(lamports)
      || row.allocationPlan?.status !== 'allocated-not-funded'
      || !launch?.onchainVerified || launch.cluster !== 'devnet'
      || launch.pumpFeeRoute?.scope !== 'per-mint-v3'
      || launch.pumpFeeRoute.programId !== programId
      || collection?.signature !== row.collectionSignature
      || collection.mint !== row.mint || collection.status !== 'collected'
      || collection.onchainVerified !== true
      || collection.programId !== programId) return [];
    const order=v3BuybackNextOrder(state, row.collectionSignature);
    const spent=v3BuybackSourceSpent(state,row.collectionSignature,programId);
    const residual=BigInt(lamports)-spent;
    if(residual<0n) return [{mint:row.mint,
      sourceCollectionSignature:row.collectionSignature,amountLamports:lamports,
      status:'inconsistent-v3-buyback-budget'}];
    return residual>0n ? [{ mint:row.mint,
      sourceCollectionSignature:row.collectionSignature,
      amountLamports:String(residual),
      status:v3BuybackPendingStatus(order.row,residual,order.previous
        ? 'verified-burn-residue' : 'awaiting-v3-buyback-executor') }] : [];
  });
}

function pendingUnindexedV3Buybacks(state, dashboard, programId) {
  if (!programId) return [];
  const verified = dashboard.unindexedStatus === 'verified'
    ? (dashboard.unindexedVaults || []).flatMap(vault => {
    if (vault.status !== 'verified' || !/^[1-9]\d*$/.test(String(vault.pendingLamports || ''))
      || Object.values(state.v3Settlements || {}).some(row => row.mint === vault.mint)) return [];
    const source = onchainBuybackSource(vault.mint);
    const order = v3BuybackNextOrder(state, source);
    return [{ mint:vault.mint, sourceCollectionSignature:'onchain',
      amountLamports:vault.pendingLamports,
      status:v3BuybackPendingStatus(order.row,vault.pendingLamports,order.previous
        ? 'verified-burn-residue' : 'awaiting-v3-buyback-executor') }];
    }) : [];
  const known = new Set(verified.map(row => row.mint));
  const reconciling = Object.values(state.v3BuybackOrders || {}).filter(row =>
    row.sourceKind === 'onchain-policy' && row.programId === programId
    && row.signature && !verifiedV3BuybackOrder(row) && !known.has(row.mint)
    && !Object.values(state.v3Settlements || {}).some(settlement => settlement.mint === row.mint))
    .map(row => ({ mint:row.mint, sourceCollectionSignature:'onchain',
      amountLamports:null, status:'verification-pending' }));
  return [...verified, ...reconciling];
}

function recordedV3XPayments(state, rewards, programId) {
  if (!programId) return [];
  return Object.entries(state.v3XClaims || {}).flatMap(([source, claim]) => {
    const launch = state.launches?.[claim.mint];
    const collection = state.collections?.[source];
    const settlement = state.v3Settlements?.[source];
    const funding = state.v3CreatorRewardFunding?.[source];
    const plan = settlement?.allocationPlan?.creatorDirected;
    const schedule = rewards.schedules?.[xClaimScheduleId(source, claim)];
    const payout = xClaimPayoutExpectation(source, claim, schedule);
    const payment = schedule?.payments?.[claim.wallet];
    if (!payout.ok || claim.status !== 'paid' || !claim.wallet || !claim.payment
      || !launch?.onchainVerified || launch.cluster !== 'devnet'
      || launch.mint !== claim.mint
      || launch.pumpFeeRoute?.scope !== 'per-mint-v3'
      || launch.pumpFeeRoute.verified !== true
      || launch.pumpFeeRoute.programId !== programId
      || String(launch.xUserId) !== String(claim.xUserId)
      || collection?.signature !== source || collection.mint !== claim.mint
      || collection.cluster !== 'devnet' || collection.scope !== 'per-mint-v3'
      || collection.status !== 'collected'
      || collection.onchainVerified !== true || collection.programId !== programId
      || settlement?.status !== 'finalized' || settlement.cluster !== 'devnet'
      || settlement.mint !== claim.mint
      || settlement.collectionSignature !== source
      || String(plan?.xUserId) !== String(claim.xUserId)
      || !/^[1-9]\d*$/.test(String(plan?.xLamports || ''))
      || !/^\d+$/.test(String(plan?.holderLamports || ''))
      || claim.amountLamports !== plan.xLamports
      || funding?.status !== 'finalized' || funding.mint !== claim.mint
      || funding.balanceDeltaVerified !== true
      || funding.amount !== String(expectedCreatorRewardAmount(funding, plan))
      || claim.fundingSignature !== funding.signature
      || schedule?.kind !== 'x' || schedule.sourceId !== payout.sourceId
      || schedule.mint !== claim.mint || schedule.asset !== 'SOL'
      || schedule.fundingSignature !== payout.fundingSignature
      || schedule.status !== 'paid' || schedule.manifest?.totalAmount !== payout.total
      || schedule.manifest.leaves?.length !== 1
      || schedule.manifest.leaves[0].recipient !== claim.wallet
      || schedule.manifest.leaves[0].amount !== payout.total
      || payment?.status !== 'paid' || payment.amount !== payout.total
      || payment.finalized !== true || payment.balanceDeltaVerified !== true
      || !/^[1-9A-HJ-NP-Za-km-z]{64,88}$/.test(String(payment.signature || ''))
      || claim.payment.signature !== payment.signature
      || claim.payment.amount !== payout.total
      || claim.payment.finalized !== true
      || claim.payment.balanceDeltaVerified !== true) return [];
    return [payment.signature];
  });
}

export const STATUS_SNAPSHOT_GRACE_MS=60_000;

// Dispatch after shared authorization and rate checks; preserve caller route order.
export function createRewardStatusRoutes({
  store, automaticRewardStore, solanaCluster, readFinalizedEvidence, clientKey,
  respond, env = process.env, solanaRpcUrl = '',
  connectionFactory = (url,config) => new Connection(url, config||'finalized'),
  readBuybackDashboard = readV3BuybackDashboard,
  readXCapability, readProgramReadiness, requireAuthorized,
  now = () => Date.now(), statusTimeoutMs = 1_000,
}) {
  const json = (...args) => { respond(...args); return true; };
  const insights = createProductInsightsRoutes({store,automaticRewardStore,solanaCluster,clientKey,respond,solanaRpcUrl});
  const experienceReads = createReadCache({ttlMs:0,maxEntries:40});
  let buybackSnapshot = null;
  const buybackReads = new Map();
  const rawBuybackReads=new Set();
  const readHistory=createBuybackHistoryReader({connectionFactory:signal=>connectionFactory(solanaRpcUrl,
    {commitment:'finalized',disableRetryOnRateLimit:true,fetch:(target,options)=>fetch(target,
      {...options,signal:AbortSignal.any([signal,AbortSignal.timeout(15_000)])})})});
  const buybackCacheKey=(state,threshold)=>allocationAuditHash({program:env.FUNDED_V3_FEE_ROUTER_PROGRAM_ID,
    hash:env.FUNDED_V3_PROGRAM_DATA_SHA256,threshold:String(threshold),settlements:state.v3Settlements||{},
    orders:state.v3BuybackOrders||{}});
  let programSnapshot = null, programRead = null;
  const executionPolicy=buybackExecutionPolicy(env);
  const withAge=(state,rows)=>rows.map(row=>buybackAgeEligible(state,row,executionPolicy,now())?{...row,ageEligible:true}:row);
  const verifiedV3Burns = state => Object.values(state.v3BuybackOrders || {}).filter(row =>
    row.status === 'finalized' && row.finalized === true
    && row.vaultDebitVerified === true && row.burnInstructionVerified === true);
  const currentDevnetBurns = state => solanaCluster === 'devnet'
    && env.FUNDED_V3_BUYBACK_ENABLED === 'true'
    && env.FUNDED_V3_FEE_ROUTER_PROGRAM_ID
    && /^[a-f0-9]{64}$/i.test(String(env.FUNDED_V3_PROGRAM_DATA_SHA256 || ''))
    ? verifiedV3Burns(state).filter(row =>
      row.programId === env.FUNDED_V3_FEE_ROUTER_PROGRAM_ID
      && row.approvedHash === env.FUNDED_V3_PROGRAM_DATA_SHA256.toLowerCase()) : [];
  async function currentProgram() {
    if (programSnapshot && now()-programSnapshot.at<15_000) return programSnapshot.value;
    if (!programRead) programRead = trackProcessOperation('reward-status-program',async () => {
      let value;
      try { value = await readProgramReadiness?.(); }
      catch { /* Current program or RPC verification failed closed. */ }
      const matched = value?.ready === true
        && value.programId === env.FUNDED_V3_FEE_ROUTER_PROGRAM_ID;
      let priceSignerReady=false;
      if(matched&&solanaCluster==='devnet'){
        try{
          const service=buybackPriceService(env);
          if(service)priceSignerReady=await priceSignerActivated(connectionFactory(solanaRpcUrl,{
            commitment:'finalized',disableRetryOnRateLimit:true,
            fetch:(url,opts)=>fetch(url,{...opts,signal:AbortSignal.timeout(5000)})}),value.programId,service.signer);
        }catch{/* Preserve unrelated program readiness when the price signer is unavailable. */}
      }
      const result = { ready:matched,priceSignerReady,
        programId:value?.programId || null, checkedAt:new Date(now()).toISOString(),
        reasons:matched ? [] : value?.reasons?.length ? value.reasons
          : value?.ready === true ? ['Current V3 program does not match this deployment.']
            : ['Current V3 program and RPC readiness are unavailable.'] };
      programSnapshot = {at:now(),value:result};
      return result;
    }).finally(() => { programRead = null; });
    return programRead;
  }
  async function buybackDashboard(state, thresholdLamports) {
    let dashboard = { status:'unavailable', thresholdLamports:String(thresholdLamports),
      collectedLamports:null, observedLamports:null, triggerReached:false,
      vaults:[], lastBurn:null };
    if (solanaCluster !== 'devnet' || !solanaRpcUrl || !env.FUNDED_V3_FEE_ROUTER_PROGRAM_ID)
      return dashboard;
    const cacheKey=buybackCacheKey(state,thresholdLamports);
    if (buybackSnapshot?.key===cacheKey && now()-buybackSnapshot.at<20_000)
      return buybackSnapshot.value;
    try {
      let pending = buybackReads.get(cacheKey);
      if (!pending) {
        if(rawBuybackReads.size>=2)return dashboard;
        pending = (async () => {
          let timer;const controller=new AbortController();
          try {
            const deadline = new Promise((_resolve, reject) => {
              timer = setTimeout(() => {controller.abort();reject(new Error('Buyback verification timed out.'));}, 25_000);
              timer.unref?.();
            });
            const raw=trackProcessOperation('reward-status-buyback-dashboard',()=>Promise.resolve().then(()=>readBuybackDashboard({ state,
              programId:env.FUNDED_V3_FEE_ROUTER_PROGRAM_ID,thresholdLamports,readHistory,
              connection:connectionFactory(solanaRpcUrl,{commitment:'finalized',disableRetryOnRateLimit:true,
                fetch:(target,options)=>fetch(target,{...options,signal:controller.signal})}) })));
            rawBuybackReads.add(raw);void raw.then(()=>rawBuybackReads.delete(raw),()=>rawBuybackReads.delete(raw));
            const value = await Promise.race([raw, deadline]);
            value.checkedAt = new Date(now()).toISOString();
            buybackSnapshot = {key:cacheKey,at:now(),value};
            return value;
          } finally { clearTimeout(timer);controller.abort(); }
        })();
        buybackReads.set(cacheKey, pending);
      }
      try { dashboard = await pending; }
      finally { if (buybackReads.get(cacheKey) === pending) buybackReads.delete(cacheKey); }
    } catch { /* An unavailable scan cannot establish current execution readiness. */ }
    return dashboard;
  }
  async function currentBuyback(rewards, dashboard, pending, program) {
    const checkedAt = new Date(now()).toISOString();
    const reasons = [];
    if (solanaCluster !== 'devnet') reasons.push('Buyback execution requires Devnet.');
    if (env.FUNDED_V3_BUYBACK_ENABLED !== 'true') reasons.push('V3 buyback execution is disabled.');
    if (!program.priceSignerReady) reasons.push('Buybacks are paused until the independent price signer is verified.');
    const worker = workerHeartbeatHealth(rewards.buybackWorkerHeartbeat,
      {now:now(),maxAgeMs:180_000,expectedCluster:'devnet'});
    if (!worker.healthy) reasons.push(...worker.reasons.map(reason=>`Buyback worker: ${reason}.`));
    if (program.ready !== true) reasons.push(...program.reasons);
    if (dashboard.status !== 'verified' || dashboard.unindexedStatus !== 'verified')
      reasons.push('Fresh buyback custody and RPC verification are unavailable.');
    if (dashboard.triggerReached !== true&&!pending.some(row=>row.ageEligible)) reasons.push('Verified buyback funding is below the execution threshold.');
    if (!pending.some(row => row.status !== 'verification-pending'
      && shouldAttemptV3Buyback(row,{triggerReached:dashboard.triggerReached,now:now()})))
      reasons.push('No verified executable buyback allocation is currently available.');
    return { ready:reasons.length === 0, checkedAt, programCheckedAt:program.checkedAt,
      workerCheckedAt:worker.checkedAt,
      custodyCheckedAt:dashboard.checkedAt || null, reasons:[...new Set(reasons)] };
  }
  async function automaticGates(state) {
    let timer;
    const thresholdLamports=buybackTriggerLamports(solanaCluster,env);
    let program=null,dashboard=null;
    try {
      await Promise.race([
        Promise.all([currentProgram().then(value=>{program=value;}),
          buybackDashboard(state,thresholdLamports).then(value=>{dashboard=value;})]),
        new Promise(resolve=>{timer=setTimeout(resolve,statusTimeoutMs);timer.unref?.();}),
      ]);
    } finally { clearTimeout(timer); }
    // A refresh still running past the short status wait keeps the last completed
    // result (with its own checkedAt) for a bounded time instead of reporting the
    // signer and custody as unverified. A refresh that completes and fails replaces it.
    const recent=snapshot=>snapshot&&now()-snapshot.at<STATUS_SNAPSHOT_GRACE_MS?snapshot.value:null;
    program??=recent(programSnapshot)
      ??{ready:false,checkedAt:null,reasons:['Current V3 program and RPC readiness are unavailable.']};
    dashboard??=(buybackSnapshot?.key===buybackCacheKey(state,thresholdLamports)?recent(buybackSnapshot):null)
      ??{status:'unavailable',triggerReached:false,thresholdLamports:String(thresholdLamports)};
    return {program,dashboard};
  }
  return async function handleRewardStatusRoutes(req, res, url) {
    if (await insights(req,res,url)) return true;
    if (req.method === 'POST' && url.pathname === '/api/buyback/worker-heartbeat') {
      if (!requireAuthorized) return json(res, 503, { error:'Worker authorization is unavailable.' });
      if (!requireAuthorized(req,res)) return true;
      if (solanaCluster !== 'devnet') return json(res, 403, { error:'Buyback worker is Devnet-only.' });
      const status = url.searchParams.get('status');
      if (!['ready','degraded','failed'].includes(status))
        return json(res, 400, { error:'A valid worker state is required.' });
      await automaticRewardStore.transaction(state => { state.buybackWorkerHeartbeat = {
        status, cluster:'devnet', at:new Date(now()).toISOString() }; });
      return json(res, 200, { recorded:true });
    }
    if (req.method === 'GET' && url.pathname === '/api/rewards/automatic') {
      const rewardRead=trackProcessOperation('reward-status-automation-snapshot',()=>typeof automaticRewardStore.readAutomationSnapshot==='function'
        ? automaticRewardStore.readAutomationSnapshot() : automaticRewardStore.read());
      const [buybackState, rewards] = await Promise.all([store.read(), rewardRead]);
      // ?mint= narrows the public schedule list (newest 20) to one coin, so its past periods stay visible.
      const scheduleMint=/^[1-9A-HJ-NP-Za-km-z]{32,44}$/.test(url.searchParams.get('mint')||'')?url.searchParams.get('mint'):null;
      const status = v3AutomaticRewardStatus(buybackState, scheduleMint?{...rewards,schedules:Object.fromEntries(Object.entries(rewards.schedules||{}).filter(([,row])=>row?.mint===scheduleMint))}:rewards);
      const xPayments = recordedV3XPayments(buybackState, rewards,
        env.FUNDED_V3_FEE_ROUTER_PROGRAM_ID);
      const {program,dashboard} = await automaticGates(buybackState);
      let xCapability;
      try { xCapability = await readXCapability?.(req,program); }
      catch { /* Current authorization or network readiness failed closed. */ }
      const xReasons = [
        ...(program.ready ? [] : program.reasons),
        ...(xCapability?.ready === true ? []
          : xCapability?.reasons?.length ? xCapability.reasons : ['Current X execution gates are unavailable.'])];
      const x = { ready:xReasons.length === 0, executionReady:xReasons.length === 0,
        historicalExecutionVerified:xPayments.length > 0, verifiedV3Payments:xPayments.length,
        checkedAt:new Date(now()).toISOString(), programCheckedAt:program.checkedAt,
        reasons:[...new Set(xReasons)] };
      status.modes.x = xPayments.length ? 'v3-x-payout-recorded' : 'unavailable';
      const recordedBurns = verifiedV3Burns(buybackState);
      const currentBurns = currentDevnetBurns(buybackState);
      const pendingBuybacks = withAge(buybackState,aggregatePendingBuybacks(buybackState,[...pendingV3Buybacks(buybackState,env.FUNDED_V3_FEE_ROUTER_PROGRAM_ID),
        ...pendingUnindexedV3Buybacks(buybackState,dashboard,env.FUNDED_V3_FEE_ROUTER_PROGRAM_ID)],
        env.FUNDED_V3_FEE_ROUTER_PROGRAM_ID,env.FUNDED_V3_BUYBACK_AGGREGATION_ENABLED==='true'));
      const buybackCurrent = await currentBuyback(rewards,dashboard,pendingBuybacks,program);
      status.modes.buyback = currentBurns.length ? 'verified-v3-devnet-execution' : 'accrual-only-execution-unavailable';
      const communityHistory=v3CommunityExecutionHistory(buybackState,rewards);
      const migrationReady = communityHistory.migrationVerified;
      const qaClaimReady = communityHistory.qaClaimVerified;
      const communityReason = 'Fresh migration eligibility, funded cycle and claim-worker readiness have not been verified.';
      status.routeReadiness = { x, community:{ ready:false, executionReady:false,
        historicalExecutionVerified:migrationReady || qaClaimReady,
        checkedAt:new Date(now()).toISOString(), reasons:[communityReason],
        qaClaimVerified:qaClaimReady, reason:communityReason },
      buyback:{ ...buybackCurrent, executionReady:buybackCurrent.ready,
        historicalExecutionVerified:recordedBurns.length > 0,
        devnetExecutorVerified:currentBurns.length > 0,
        verifiedV3Burns:currentBurns.length, recordedV3Burns:recordedBurns.length,
        pending:pendingBuybacks,
        reason:buybackCurrent.reasons[0] || null } };
      return json(res, 200, status);
    }
    if (req.method === 'GET' && url.pathname === '/api/buyback/status') {
      const rewardRead=trackProcessOperation('reward-status-worker-health',()=>typeof automaticRewardStore?.readWorkerHealth==='function'
        ? automaticRewardStore.readWorkerHealth() : automaticRewardStore?.read?.() || {});
      const [state,rewards] = await Promise.all([store.read(),rewardRead]);
      const thresholdLamports = buybackTriggerLamports(solanaCluster, env);
      const workerWait=url.searchParams.get('wait')==='worker';
      if(workerWait&&!requireAuthorized)return json(res,503,{error:'Worker authorization is unavailable.'});
      if(workerWait&&!requireAuthorized(req,res))return true;
      const gates=workerWait?{dashboard:await buybackDashboard(state,thresholdLamports),program:await currentProgram()}
        :await automaticGates(state);
      const {dashboard,program}=gates;
      const pending = withAge(state,aggregatePendingBuybacks(state,[...pendingV3Buybacks(state,env.FUNDED_V3_FEE_ROUTER_PROGRAM_ID),
        ...pendingUnindexedV3Buybacks(state,dashboard,env.FUNDED_V3_FEE_ROUTER_PROGRAM_ID)],
        env.FUNDED_V3_FEE_ROUTER_PROGRAM_ID,env.FUNDED_V3_BUYBACK_AGGREGATION_ENABLED==='true'));
      const current = await currentBuyback(rewards,dashboard,pending,program);
      return json(res, 200, { cluster:solanaCluster, custody:'v3-mint-category-vault',
        minimumOrderLamports:String(MIN_V3_BUYBACK_ORDER_LAMPORTS),
        executionPolicy:{...executionPolicy,ageMinimumLamports:String(executionPolicy.ageMinimumLamports),
          maxOrderLamports:String(executionPolicy.maxOrderLamports),dailyCapLamports:String(executionPolicy.dailyCapLamports)},
        executionReady:current.ready, priceSignerReady:program.priceSignerReady===true, executionCheckedAt:current.checkedAt,
        executionReasons:current.reasons, workerCheckedAt:current.workerCheckedAt,
        historicalExecutionVerified:verifiedV3Burns(state).length > 0,
        automationEnabled:solanaCluster==='devnet'&&env.FUNDED_V3_BUYBACK_ENABLED==='true',
        mainnetReady:false, pending,
        budgetSummary:buybackOrderSizeSummary(pending),
        dashboard,
        refreshing:Boolean(programRead)||buybackReads.has(buybackCacheKey(state,thresholdLamports)),
        ...(dashboard.status!=='verified'&&buybackSnapshot?.key===buybackCacheKey(state,thresholdLamports)&&buybackSnapshot?.value?.status==='verified'?{
          lastVerified:{...buybackSnapshot.value,fresh:false}}:{}),
        receipts:verifiedV3Burns(state)
          .map(({preparedTransaction,signedTransaction,pumpData,pumpKeys,...row})=>row) });
    }
    if (req.method === 'GET' && url.pathname === '/api/jackpots/status') {
      if (solanaCluster !== 'devnet' || String(process.env.VITE_JACKPOT_ENABLED || '').toLowerCase() !== 'true')
        return json(res, 404, { error:'Jackpot preview is disabled.' });
      return json(res, 200, jackpotPreview(Math.floor(Date.now() / 1000), solanaCluster));
    }
    if (req.method === 'GET' && url.pathname === '/api/rewards/experience') {
      if (!await store.chargeRpcRate(`reward-experience:${clientKey(req)}`, 1, 30, Math.floor(Date.now() / 60_000) * 60_000))
        return json(res, 429, { error:'Reward proof request limit reached; retry shortly.' });
      let wallet = null, mint = null;
      try {
        if (url.searchParams.has('wallet')) wallet = new PublicKey(url.searchParams.get('wallet')).toBase58();
        if (url.searchParams.has('mint')) mint = new PublicKey(url.searchParams.get('mint')).toBase58();
      } catch { return json(res, 400, { error:'A valid Solana wallet and mint are required.' }); }
      const experience = await experienceReads(`${wallet || '*'}:${mint || '*'}`,async()=>{
        const rewardRead = trackProcessOperation('reward-status-financial-snapshot',()=>typeof automaticRewardStore.readFinancialSnapshot === 'function'
          ? automaticRewardStore.readFinancialSnapshot() : automaticRewardStore.read());
        const [state,rewards] = await Promise.all([store.read(),rewardRead.catch(()=>null)]);
        return v3RewardExperience(state,rewards,solanaCluster,wallet,mint);
      });
      return json(res, 200, experience);
    }
    return false;
  };
}
