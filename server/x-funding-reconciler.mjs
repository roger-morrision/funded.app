import {createWorkerLifecycle} from './worker-lifecycle.mjs';
import { isDeepStrictEqual } from 'node:util';
import { Connection } from '@solana/web3.js';
import { rewardAddresses } from './automatic-reward-chain.mjs';
import { loadFinalizedV3RewardFunding } from './v3-reward-funding-proof.mjs';
import { financialRecordNetwork } from './financial-network.mjs';
import { hasXWalletPrefundingMarker } from './v3-reward-funding-records.mjs';
import {requireGenerationBoundaryAdmission} from './devnet-generation-financial-boundary.mjs';
import {requireGenerationDailySources} from './devnet-generation-daily-boundary.mjs';

// Finish legacy transfers that finalize after their request stops waiting.
// The native wallet path reconciles its own wires and fee evidence when the owner returns.
export async function reconcileXFundingRows({ store, connection, programId, authority, cluster = 'devnet',
  minAgeMs = 120_000, now = Date.now(), loadFunding = loadFinalizedV3RewardFunding, logger = console,generation }) {
  const state = await store.read();
  const rows = state.v3CreatorRewardFunding || {};
  const done = [];
  const seen = new Set();
  for (const row of Object.values(rows)) {
    if (!row?.batch || hasXWalletPrefundingMarker(row) || row.status !== 'verification-pending' || !row.signature || seen.has(row.signature)) continue;
    seen.add(row.signature);
    if (now - Date.parse(row.startedAt || 0) < minAgeMs) continue;
    const { batch } = row, launch = state.launches?.[row.mint];
    const members = batch.sources.map(item => rows[item.source]);
    if (members.some(member => !member || hasXWalletPrefundingMarker(member)
      || member.signature !== row.signature || !isDeepStrictEqual(member.batch, batch))) continue;
    if (!launch?.onchainVerified || launch.pumpFeeRoute?.scope !== 'per-mint-v3' || launch.pumpFeeRoute.programId !== programId) continue;
    try {
      const recipient = rewardAddresses({ programId, authority:authority.publicKey, mint:row.mint }).vault;
      if (recipient.toBase58() !== row.recipient) continue;
      const proof = await loadFunding({ connection, signature:row.signature, programId, mint:row.mint, cluster,
        authority:authority.publicKey, creator:launch.creatorWallet, initialAuthority:launch.pumpFeeRoute.initialAuthority,
        withdrawalId:Buffer.from(batch.withdrawalId, 'hex'), category:0, amount:BigInt(batch.totalAmount), recipient,
        split:launch.pumpFeeRoute.protocolSplit, protectedPolicy:true, beneficiary:1, holderAmount:0n });
      if (!proof || !financialRecordNetwork(proof, cluster, { legacyDevnet:true }) || proof.signature !== row.signature
        || proof.amount !== batch.totalAmount || proof.balanceDeltaVerified !== true || proof.recipient !== row.recipient) continue;
      // Native historical proof remains inspectable, but publishing a funded
      // entitlement requires every immutable managed source in this batch.
      await requireGenerationDailySources({generation,store,sources:members,operation:'fund',intentId:`x-funding:${row.signature}`,intent:{row,batch}});
      const saved = await store.update(current => {
        const live = batch.sources.map(item => current.v3CreatorRewardFunding?.[item.source]);
        if (live.some(member => !member || hasXWalletPrefundingMarker(member)
          || member.status !== 'verification-pending' || member.signature !== row.signature
          || !isDeepStrictEqual(member.batch, batch))) return false;
        for (const item of batch.sources) {
          const member = current.v3CreatorRewardFunding[item.source];
          current.v3CreatorRewardFunding[item.source] = { ...member,...proof, amount:item.amount, batchTotalAmount:batch.totalAmount,
            collectionSignature:item.source, batch, status:'finalized', finalizedAt:member.finalizedAt || new Date().toISOString() };
        }
        return true;
      });
      if (saved) { done.push(row.signature); logger.log(JSON.stringify({ event:'x_funding_reconciled', signature:row.signature, collections:batch.sources.length })); }
    } catch (error) {
      logger.error(JSON.stringify({ event:'x_funding_reconcile_failed', reason:String(error.message || error).slice(0, 180) }));
    }
  }
  return done;
}

export function startXFundingReconciler({ solanaCluster, solanaRpcUrl, store, v3AuthorityKeypair, env = process.env,
  scheduleInterval = setInterval, cancelInterval = clearInterval, createConnection = url => new Connection(url, 'finalized'), logger = console,generation }) {
  requireGenerationBoundaryAdmission(generation);
  const programId = String(env.FUNDED_V3_FEE_ROUTER_PROGRAM_ID || '').trim();
  if (solanaCluster !== 'devnet' || !store || !programId || env.FUNDED_V3_CREATOR_REWARD_FUNDING_ENABLED !== 'true') return null;
  let authority;
  try { authority = v3AuthorityKeypair(); } catch { return null; }
  if (!authority?.publicKey) return null;
  const connection = createConnection(solanaRpcUrl);
  const worker = createWorkerLifecycle({name:'x-funding-reconciler',scheduleInterval,cancelInterval});
  let running = false;
  const tick = async () => {
    if (running) return [];
    running = true;
    try { return await reconcileXFundingRows({ store, connection, programId, authority, cluster:solanaCluster, logger,generation }); }
    finally { running = false; }
  };
  worker.interval(tick, 60_000).unref();
  return {tick:() => worker.run(tick),stop:worker.stop,drain:worker.drain};
}
