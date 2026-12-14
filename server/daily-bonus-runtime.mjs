import {createWorkerLifecycle} from './worker-lifecycle.mjs';
import { Connection } from '@solana/web3.js';
import { readFileSync } from 'node:fs';
import { DAILY_BONUS_POLICY } from '../config/daily-bonus.js';
import { createDailyBonusService } from './daily-bonus-service.mjs';
import { dailyBonusWork } from './daily-bonus-queue.mjs';
import { bonusSchedule } from './daily-bonus-schedule.mjs';
import {financialProgramAllowed} from './financial-network.mjs';
import { createHeliusBonusPriceReader, historicalPriceFailure } from './daily-bonus-helius-price.mjs';
import { createDevnetBonusPriceReader } from './daily-bonus-devnet-price.mjs';
import { createDailyBonusUsdEvidenceIndex } from './daily-bonus-usd-index.mjs';
import {requireGenerationBoundaryAdmission} from './devnet-generation-financial-boundary.mjs';

export function createDailyBonusRuntime({ store, rewardStore, solanaCluster, solanaRpcUrl,
  v3AuthorityKeypair, env = process.env, logger = console,
  serviceFactory = createDailyBonusService, scheduleTimeout = setTimeout, cancelTimeout = clearTimeout, now = () => Math.floor(Date.now() / 1000),generation }) {
  let service, schedule, unavailable = 'Daily bonus requires a configured reviewed program and authority for the selected network.';
  try {
    requireGenerationBoundaryAdmission(generation);
    schedule = bonusSchedule({ cluster:solanaCluster,env });
    // Production activation remains a separate reviewed release step. Network-aware
    // readers and manifests can be exercised without loading a Mainnet authority.
    if (solanaCluster==='devnet'&&financialProgramAllowed(solanaCluster,env.FUNDED_V3_FEE_ROUTER_PROGRAM_ID,env.FUNDED_V3_PROGRAM_DATA_SHA256)
      && env.FUNDED_V3_FEE_ROUTER_PROGRAM_ID
      && /^[a-f0-9]{64}$/i.test(String(env.FUNDED_V3_PROGRAM_DATA_SHA256 || ''))) {
      const pairedEnabled=env.FUNDED_DAILY_BONUS_PAIRED_ENABLED==='true';
      const priceFile=String(env.FUNDED_HELIUS_MAINNET_RPC_URL_FILE||'');
      // QA Devnet may read Pyth history from Devnet blocks instead of a Mainnet provider.
      const devnetPrice=env.FUNDED_DAILY_BONUS_DEVNET_PRICE==='true';
      if (pairedEnabled && !priceFile && !devnetPrice) throw new Error('A private Helius historical price file is required for paired Daily bonuses.');
      const readUsdEvidence=pairedEnabled?createDailyBonusUsdEvidenceIndex({rewardStore,store,generation,
        readPrice:devnetPrice?createDevnetBonusPriceReader({connection:new Connection(solanaRpcUrl,'finalized')})
          :createHeliusBonusPriceReader({rpcUrl:readFileSync(priceFile,'utf8').trim()})}):null;
      service = serviceFactory({ store, rewardStore,generation,
        connection:new Connection(solanaRpcUrl, 'finalized'), cluster:solanaCluster,
        programId:env.FUNDED_V3_FEE_ROUTER_PROGRAM_ID, authority:v3AuthorityKeypair(),
        expectedProgramDataSha256:env.FUNDED_V3_PROGRAM_DATA_SHA256,
        payoutEnabled:env.FUNDED_DAILY_BONUS_PAYOUT_ENABLED === 'true', now, schedule,
        scoringBasis:pairedEnabled?'common-usd-v2':'lamports-v1',readUsdEvidence });
    }
  } catch { service = null; }
  const worker = createWorkerLifecycle({name:'daily-bonuses',scheduleTimeout,cancelTimeout});
  let running = false, started = false;
  const failureStatus=error=>historicalPriceFailure(error)||{reason:String(error.message||error).slice(0,180)};
  // Five-minute QA windows older than two hours keep their snapshot but drop
  // the settlement index used to build it; the ledger file stays small.
  async function pruneQaIndexes() {
    const horizon = now() - 2 * 3600;
    await rewardStore.transaction(state => {
      for (const bucket of ['dailyBonusIndexes', 'dailyBonusSettlementIndexes']) {
        for (const day of Object.keys(state[bucket] || {})) {
          if (!day.startsWith('qa5m:') || !state.dailyBonusSnapshots?.[day]) continue;
          const start = Date.parse(day.slice(5).split('@')[0]) / 1000;
          if (Number.isFinite(start) && start < horizon) delete state[bucket][day];
        }
      }
    });
  }
  async function tick() {
    if (!service || running) return;
    running = true;
    try {
      const app = await store.read();
      let work = await dailyBonusWork({ app, ledger:await rewardStore.read(), now:now(), schedule,generation,store,rewardStore,
        cluster:solanaCluster,programId:env.FUNDED_V3_FEE_ROUTER_PROGRAM_ID });
      if (!work.eligible) {
        await rewardStore.transaction(state => { state.dailyBonusServiceStatus = { status:'waiting-for-eligible-launch', checkedAt:new Date().toISOString() }; });
        return;
      }
      if (schedule.periodSeconds === 300) await pruneQaIndexes();
      const failures = [];
      let indexing = false;
      let progressing = false;
      for (const day of work.missing) {
        try {
          const result = await service.capture(day); indexing ||= result.status === 'indexing';
          progressing ||= result.status === 'indexing' && (result.progress?.completedRoutes < result.progress?.routes
            || result.reason === 'Verifying finalized settlement coverage.');
        }
        catch (error) { failures.push({ day, ...failureStatus(error) }); }
        await rewardStore.transaction(state => { state.dailyBonusCaptureCursor = day; });
      }
      if (env.FUNDED_DAILY_BONUS_PAYOUT_ENABLED === 'true') {
        work = await dailyBonusWork({ app, ledger:await rewardStore.read(), now:now(), schedule,generation,store,rewardStore,
          cluster:solanaCluster,programId:env.FUNDED_V3_FEE_ROUTER_PROGRAM_ID });
        for (const day of work.pending) {
          try { await service.execute(day); }
          catch (error) { failures.push({ day, ...failureStatus(error) }); }
          await rewardStore.transaction(state => { state.dailyBonusWorkCursor = day; });
        }
      }
      await rewardStore.transaction(state => { state.dailyBonusServiceStatus = {
        status:failures.length ? 'degraded' : indexing ? 'indexing' : 'active', failures,
        checkedAt:new Date(now() * 1000).toISOString() }; });
      return progressing;
    } catch (error) {
      const failure = failureStatus(error);
      await rewardStore.transaction(state => { state.dailyBonusServiceStatus = { status:'blocked', ...failure, checkedAt:new Date().toISOString() }; });
      logger.error(JSON.stringify({ event:'daily_bonus_blocked', ...failure }));
    } finally { running = false; }
  }
  return {
    async handle(req, res, url, { body, requireAuthorized, respond }) {
      if (!url.pathname.startsWith('/api/daily-bonus')) return false;
      res.setHeader('cache-control', 'no-store');
      if (req.method === 'GET' && url.pathname === '/api/daily-bonus/dashboard') {
        if (!service) { respond(res, 503, { error:unavailable, code:'BONUS_NOT_CONFIGURED' }); return true; }
        try {
          const value = await service.dashboard({ category:url.searchParams.get('category') || 'all',
            page:Number(url.searchParams.get('page') || 1) });
          respond(res, 200, { ...value, snapshotEnabled:env.FUNDED_DAILY_BONUS_ENABLED === 'true',
            payoutEnabled:env.FUNDED_DAILY_BONUS_PAYOUT_ENABLED === 'true',
            worker:(await (rewardStore.readWorkerHealth?.() || rewardStore.read())).dailyBonusServiceStatus || { status:'not-started' } });
        } catch (error) { respond(res, 400, { error:String(error.message || error) }); }
        return true;
      }
      if (req.method === 'GET' && url.pathname === '/api/daily-bonus') {
        const health = (await (rewardStore.readWorkerHealth?.() || rewardStore.read())).dailyBonusServiceStatus || { status:'not-started' };
        respond(res, 200, service ? { ...await service.status(), worker:health, snapshotEnabled:env.FUNDED_DAILY_BONUS_ENABLED === 'true' }
          : { cluster:solanaCluster, policy:DAILY_BONUS_POLICY, snapshots:[], payoutEnabled:false, snapshotEnabled:false,
            worker:{ status:'unavailable', reason:unavailable } });
        return true;
      }
      if (req.method === 'POST' && ['/api/daily-bonus/snapshot', '/api/daily-bonus/execute', '/api/daily-bonus/reconcile'].includes(url.pathname)) {
        if (!requireAuthorized(req, res)) return true;
        if (!service) { respond(res, 503, { error:unavailable }); return true; }
        const input = await body(req);
        try {
          const value = url.pathname.endsWith('/snapshot') ? await service.capture(input?.day)
            : url.pathname.endsWith('/reconcile') ? await service.reconcile(input?.day,{...input,actor:'api-token'})
              : await service.execute(input?.day);
          respond(res, 200, value);
        } catch (error) { respond(res, 409, { error:String(error.message || error) }); }
        return true;
      }
      return false;
    },
    tick:() => worker.run(tick),
    stop:worker.stop,
    drain:worker.drain,
    async operate(action, input, actor) {
      if (!service) throw new Error(unavailable);
      if (action === 'snapshot') return service.capture(input.day);
      if (action === 'review') return service.review(input.day,input.expectedHash);
      if (action === 'reconcile') return service.reconcile(input.day,{ ...input, actor });
      throw new Error('Unknown daily bonus operation.');
    },
    start() {
      if (!service || worker.stopped || env.FUNDED_DAILY_BONUS_ENABLED !== 'true') return false;
      if (started) return true;
      started = true;
      const run = async () => {
        let progressing = false;
        try { progressing = await tick(); }
        catch (error) {
          logger.error(JSON.stringify({ event:'daily_bonus_storage_failed', ...failureStatus(error) }));
          throw error;
        } finally {
          worker.timeout(run, progressing ? 10_000 : schedule.periodSeconds === 300 ? 30_000 : 5 * 60_000)?.unref();
        }
      };
      worker.timeout(run, 15_000).unref();
      return true;
    },
  };
}
