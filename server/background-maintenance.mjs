import {createWorkerLifecycle} from './worker-lifecycle.mjs';
import { Connection } from '@solana/web3.js';
import { indexCommunityClaims } from './community-claim-index.mjs';
import { closeExpiredCommunityDrops } from './community-drop-closer.mjs';
import { pruneShareVisits } from './share-visits.mjs';
import { createAutomaticRewardChain, DEVNET_GENESIS_HASH } from './automatic-reward-chain.mjs';
import { cycleIntentRecorder } from './guardian-cycle-intents.mjs';
import { createHolderHistoryIndexer } from './holder-history-indexer.mjs';
import { createRewardScheduler, protocolRewardWallets } from './reward-scheduler.mjs';
import { createHolderRewardQuoteReader } from './holder-reward-quote.mjs';
import { QA_HOLDER_POLICY, qaHolderMinimums, qaShortHolderMintSelected } from './devnet-qa-minimums.mjs';
import { rewardHeartbeat } from './reward-heartbeat.mjs';
import {isRewardFileQueueCapacityRefusal} from './automatic-reward-file-repository.mjs';

// The first cleanup must finish before the HTTP server starts accepting requests.
export async function startShareVisitCleanup({ store, scheduleInterval = setInterval, cancelInterval = clearInterval, logger = console }) {
  const worker = createWorkerLifecycle({name:'share-visit-cleanup',group:'maintenance',scheduleInterval,cancelInterval});
  async function pruneStoredShareVisits() {
    const state = await store.read();
    const expired = pruneShareVisits(structuredClone(state.shareVisits || {}));
    if (expired) await store.update(current => pruneShareVisits(current.shareVisits ||= {}));
  }
  await worker.run(pruneStoredShareVisits);
  worker.interval(async () => {
    try { await pruneStoredShareVisits(); }
    catch (error) { logger.error('Share visit cleanup failed:', error); throw error; }
  }, 24 * 60 * 60 * 1000).unref();
  return {stop:worker.stop,drain:worker.drain};
}

export function startCommunityClaimIndex({
  solanaCluster, solanaRpcUrl, fundedTokenMint, automaticRewardStore, store,
  v3AuthorityKeypair,
  env = process.env, scheduleTimeout = setTimeout, scheduleInterval = setInterval,
  cancelTimeout = clearTimeout, cancelInterval = clearInterval,
  createConnection = url => new Connection(url, 'finalized'),
  indexClaims = indexCommunityClaims, closeExpired = closeExpiredCommunityDrops, logger = console,
}) {
  if(solanaCluster!=='devnet')return;
  let authority, signer;
  try { signer = v3AuthorityKeypair?.(); authority = signer?.publicKey?.toBase58(); } catch { return; }
  if (solanaCluster !== 'devnet' || !fundedTokenMint || !authority
    || !env.FUNDED_V3_FEE_ROUTER_PROGRAM_ID
    || !/^[a-f0-9]{64}$/i.test(String(env.FUNDED_V3_PROGRAM_DATA_SHA256 || ''))) return;
  const worker = createWorkerLifecycle({name:'community-claim-index',scheduleTimeout,scheduleInterval,cancelTimeout,cancelInterval});
  let indexing = false;
  const refreshCommunityClaimIndex = async () => {
    if (indexing) return;
    indexing = true;
    try {
      const result = await indexClaims({ connection: createConnection(solanaRpcUrl),
        ledger: automaticRewardStore, programId: env.FUNDED_V3_FEE_ROUTER_PROGRAM_ID,
        authority, eligibilityMint: fundedTokenMint,
        expectedProgramDataSha256: env.FUNDED_V3_PROGRAM_DATA_SHA256 });
      logger.log(JSON.stringify({ event: 'community_claim_indexed', drops: result.drops.length,
        claims: result.payments.length, indexedAt: result.indexedAt }));
      // Return unclaimed tokens to the app owner once a drop's window ends.
      if (env.FUNDED_COMMUNITY_DROP_AUTO_CLOSE !== 'false') await closeExpired({ connection: createConnection(solanaRpcUrl),
        ledger: automaticRewardStore, store, programId: env.FUNDED_V3_FEE_ROUTER_PROGRAM_ID, authority: signer,
        expectedProgramDataSha256:env.FUNDED_V3_PROGRAM_DATA_SHA256,cluster:solanaCluster,logger });
    } catch (error) {
      logger.error(JSON.stringify({ event: 'community_claim_index_failed', reason: String(error.message || error).slice(0, 180) }));
    } finally { indexing = false; }
  };
  worker.timeout(refreshCommunityClaimIndex, 5_000).unref();
  worker.interval(refreshCommunityClaimIndex, 3 * 60_000).unref();
  return {stop:worker.stop,drain:worker.drain};
}

export function startV3HolderRewardWorker({ solanaCluster, solanaRpcUrl,
  automaticRewardStore, v3AuthorityKeypair, env = process.env,
  scheduleTimeout = setTimeout, scheduleInterval = setInterval,
  cancelTimeout = clearTimeout, cancelInterval = clearInterval,
  createConnection = url => new Connection(url, 'finalized'), logger = console }) {
  if (solanaCluster !== 'devnet' || env.FUNDED_V3_HOLDER_WORKER_ENABLED !== 'true'
    || !env.FUNDED_V3_FEE_ROUTER_PROGRAM_ID
    || !/^[a-f0-9]{64}$/i.test(String(env.FUNDED_V3_PROGRAM_DATA_SHA256 || '')))
    return false;
  let authority;
  try { authority = v3AuthorityKeypair(); } catch { return false; }
  if (!authority?.publicKey) return false;
  const connection = createConnection(solanaRpcUrl);
  const holderRpcUrl = env.SOLANA_HOLDER_INDEX_RPC_URL || solanaRpcUrl;
  const holderConnection = createConnection(holderRpcUrl);
  const chain = createAutomaticRewardChain({ connection,
    programId:env.FUNDED_V3_FEE_ROUTER_PROGRAM_ID, authority,
    expectedProgramDataSha256:env.FUNDED_V3_PROGRAM_DATA_SHA256, recordIntent:cycleIntentRecorder(automaticRewardStore) });
  const indexer = createHolderHistoryIndexer({ connection:holderConnection,
    store:automaticRewardStore, rpcUrl:holderRpcUrl,
    // Five-minute Devnet QA periods sample every minute; six hours of history is plenty.
    ...(solanaCluster === 'devnet' && env.FUNDED_QA_SHORT_REWARD_PERIODS === 'true' ? { maxSnapshotsPerMint:360 } : {}),
    expectedGenesisHash:DEVNET_GENESIS_HASH });
  const scheduler = createRewardScheduler({ store:automaticRewardStore, chain, indexer,
    captureSnapshots:env.FUNDED_HOLDER_INDEXER_EXTERNAL!=='true',
    protocolWallets:protocolRewardWallets(env, authority.publicKey),
    quoteReader:createHolderRewardQuoteReader({ connection:holderConnection, env }) });
  const migrateFundedV3Programs = async () => {
    const state = await automaticRewardStore.read();
    const fundedMints = new Set(Object.values(state.rewardPools || {})
      .filter(pool => String(pool.id).startsWith('v3:') && pool.asset === 'SOL')
      .map(pool => pool.mint));
    for (const config of Object.values(state.programs || {})) {
      if (!fundedMints.has(config.mint) || config.asset !== 'SOL') continue;
      const qaMinimums = qaHolderMinimums(config.mint, solanaCluster, env);
      const eligibilityPolicy = qaMinimums ? QA_HOLDER_POLICY : 'usd-20-hourly-v1';
      const shortQa = qaShortHolderMintSelected(config.mint, solanaCluster, env);
      const periodSeconds = shortQa ? 300 : 3600;
      if (config.periodSeconds === periodSeconds
        && config.eligibilityPolicy === eligibilityPolicy
        && JSON.stringify(config.qaMinimums || null) === JSON.stringify(qaMinimums)) continue;
      const now = Math.floor(Date.now() / 1000);
      const policyChanged = config.eligibilityPolicy !== eligibilityPolicy
        || JSON.stringify(config.qaMinimums || null) !== JSON.stringify(qaMinimums);
      await scheduler.register({ ...config, periodSeconds,
        sampleIntervalSeconds:shortQa ? 60 : 300, payoutDelaySeconds:0,
        eligibilityPolicy, qaMinimums,
        firstPeriodStart:config.periodSeconds === periodSeconds && !policyChanged
          ? config.firstPeriodStart
          : Math.ceil(now / periodSeconds) * periodSeconds });
    }
  };
  const worker = createWorkerLifecycle({name:'v3-holder-payouts',scheduleTimeout,scheduleInterval,cancelTimeout,cancelInterval});
  let running = false;
  const tick = async () => {
    if (running) return;
    running = true;
    try {
      await migrateFundedV3Programs();
      const result = await scheduler.tick();
      logger.log(JSON.stringify({ event:'v3_holder_reward_tick',
        status:result.status, submitted:result.submitted,
        captured:result.captured }));
    } catch (error) {
      logger.error(JSON.stringify({ event:'v3_holder_reward_tick_failed',
        reason:String(error.message || error).slice(0, 180) }));
    } finally { running = false; }
  };
  worker.timeout(tick, 5_000).unref();
  worker.interval(tick, 60_000).unref();
  // Readiness heartbeat, independent of long ticks.
  let beating = false;
  worker.interval(async () => {
    if (beating) return;
    beating = true;
    try { await rewardHeartbeat({ store:automaticRewardStore, chain }); }
    catch (error) { if(!isRewardFileQueueCapacityRefusal(error))throw error; }
    finally { beating = false; }
  }, 60_000).unref();
  return {tick:() => worker.run(tick),stop:worker.stop,drain:worker.drain};
}
