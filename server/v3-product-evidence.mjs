import {PublicKey} from '@solana/web3.js';
import {assertRpcNetwork, requireSolanaCluster} from '../solana-network.js';
import {deriveMintRouterV3, directedGrossUnits, verifyMintPolicyV3Account} from '../mint-router-v3.js';
import {loadFinalizedV3PumpCollection} from './v3-finalized-collection.mjs';
import {loadFinalizedV3Settlement} from './v3-settlement-proof.mjs';
import {v3AllocationPlan} from './v3-allocation-plan.mjs';
import {readProgramDataEvidence} from './program-data-evidence.mjs';
import {financialProgramAllowed} from './financial-network.mjs';
import {mainnetReleaseVerified} from './mainnet-program.mjs';
import {trackProcessOperation} from './process-lifecycle.mjs';

const snapshots = new WeakMap();
const signature = value => /^[1-9A-HJ-NP-Za-km-z]{64,88}$/.test(String(value || ''));
const positive = value => /^(?:[1-9]\d*)$/.test(String(value));
export const V3_PRODUCT_EVIDENCE_SCOPE = 'native-v3-registered-sol-collections';

export function isCurrentV3ProductLaunch(launch, cluster, programId = null) {
  try {
    const route = launch?.pumpFeeRoute;
    return launch?.onchainVerified === true && launch.cluster === cluster
      && route?.scope === 'per-mint-v3' && (!programId || route.programId === programId)
      && new PublicKey(launch.creatorWallet).toBase58() === launch.creatorWallet
      && deriveMintRouterV3(route.programId, launch.mint).address.toBase58() === launch.creator
      && route.router === launch.creator;
  } catch { return false; }
}

export function currentV3ProductCollections(state, cluster, programId = null) {
  return Object.entries(state.collections || {}).filter(([key,row]) => key === row?.signature && row?.cluster === cluster
    && row.scope === 'per-mint-v3' && row.status === 'collected' && row.onchainVerified === true
    && signature(row.signature) && positive(row.collectedLamports)
    && isCurrentV3ProductLaunch(state.launches?.[row.mint], cluster, programId)
    && state.launches[row.mint].mint === row.mint
    && row.programId === state.launches[row.mint].pumpFeeRoute.programId
    && row.router === state.launches[row.mint].creator).map(([,row])=>row);
}

// Read facts only. This identity cannot authorize a transaction or a write.
// JSON copies and a different ledger snapshot never become native evidence.
export function v3ProductEvidenceFacts(evidence, state, cluster) {
  const retained = snapshots.get(evidence);
  return retained?.state === state && retained.facts.cluster === cluster
    ? structuredClone(retained.facts) : null;
}

export function createV3ProductEvidenceReader({store, connection, cluster, programId, expectedProgramDataSha256}) {
  requireSolanaCluster(cluster);
  let pending = null, cached = null, expires = 0, stopped = false;
  const active = new Set();
  const load = async () => {
    const state = await store.read(), started = Date.now();
    const records = currentV3ProductCollections(state, cluster, programId);
    const collections = [], allocations = [];
    let programVerified = false, next = 0;
    try {
      if (!programId || !/^[a-f0-9]{64}$/i.test(String(expectedProgramDataSha256 || ''))
        || !financialProgramAllowed(cluster,programId,expectedProgramDataSha256))
        throw new Error('A reviewed V3 program is required.');
      await assertRpcNetwork(connection, cluster);
      const program = await readProgramDataEvidence(connection, programId, {cluster, rpcUrl:''});
      programVerified = program.account?.executable === true
        && program.sha256 === expectedProgramDataSha256.toLowerCase()
        && (cluster !== 'mainnet-beta' || mainnetReleaseVerified(program,programId,expectedProgramDataSha256));
    } catch { /* Missing program evidence leaves the amounts unavailable. */ }
    if (programVerified) await Promise.all(Array.from({length:4}, async () => {
      while (!stopped && next < Math.min(records.length, 128) && Date.now() - started < 30_000) {
        const row = records[next++], launch = state.launches[row.mint];
        try {
          const proof = await loadFinalizedV3PumpCollection({connection, cluster,
            programId, mint:row.mint, signature:row.signature, launch});
          if (!proof || proof.signature !== row.signature || proof.mint !== row.mint
            || proof.router !== row.router || String(proof.expectedLamports) !== String(row.collectedLamports)) continue;
          collections.push({signature:proof.signature, mint:proof.mint, router:proof.router,
            programId, collectedLamports:String(proof.expectedLamports), slot:proof.slot});
          const recorded = state.v3Settlements?.[row.signature];
          if (recorded?.status !== 'finalized' || recorded.mint !== row.mint
            || recorded.collectionSignature !== row.signature || !signature(recorded.settlementSignature)
            || recorded.cluster && recorded.cluster !== cluster) continue;
          const policy = await verifyMintPolicyV3Account({connection, programId, mint:row.mint,
            creator:launch.creatorWallet, initialAuthority:launch.pumpFeeRoute.initialAuthority,
            split:launch.pumpFeeRoute.protocolSplit});
          const directed = directedGrossUnits(launch.feeDistribution?.creatorDirected?.shares);
          if (!policy.verified || !Array.isArray(policy.directedUnits)
            || directed.some((units,index)=>units !== policy.directedUnits[index])) continue;
          const settlement = await loadFinalizedV3Settlement({connection, cluster, programId,
            mint:row.mint, signature:recorded.settlementSignature, authority:launch.pumpFeeRoute.initialAuthority,
            creator:launch.creatorWallet, claimId:proof.claimId, expectedLamports:proof.expectedLamports,
            split:launch.pumpFeeRoute.protocolSplit, includePosition:true});
          if (!settlement?.position || settlement.slot < proof.slot) continue;
          if (settlement.slot === proof.slot) {
            const order = (await connection.getBlockSignatures(proof.slot,'finalized'))?.signatures;
            if (!Array.isArray(order) || order.filter(value=>value === proof.signature).length !== 1
              || order.filter(value=>value === recorded.settlementSignature).length !== 1
              || order.indexOf(proof.signature) >= order.indexOf(recorded.settlementSignature)) continue;
          }
          allocations.push(v3AllocationPlan({launch, cluster, settlement:{...settlement, programId,
            collectionSignature:row.signature, settlementSignature:recorded.settlementSignature}}));
        } catch { /* An invalid or unavailable native source never falls back to stored amounts. */ }
      }
    }));
    const status = stopped || !programVerified ? 'unavailable' : records.length === 0 ? 'no-records'
      : collections.length === records.length ? 'onchain-indexed' : 'partial';
    const facts = {cluster, programId, programVerified, records:structuredClone(records), collections, allocations};
    const evidence = {cluster, commitment:'finalized', scope:V3_PRODUCT_EVIDENCE_SCOPE, status,
      generatedAt:new Date().toISOString(), coverage:{recordedCollections:records.length,
        checkedCollections:next, verifiedCollections:collections.length, verifiedAllocations:allocations.length,
        limit:128, collectionScope:'registered-sol-collections'}};
    return {state, evidence, facts};
  };
  const read = async () => {
    if (stopped) throw Object.assign(new Error('Product evidence reader is stopped.'), {code:'PROCESS_ADMISSION_CLOSED'});
    if (cached && Date.now() < expires) return cached;
    if (!pending) {
      const work = trackProcessOperation('v3-product-native-evidence', async scope => {
        let result;
        try {result = await load();}
        finally {await scope.drain();}
        const {state,evidence,facts} = result;
        if (!stopped) snapshots.set(evidence,{state,facts:structuredClone(facts)});
        return {state,evidence};
      });
      active.add(work);
      pending = work.then(value => {cached = value; expires = Date.now() + 30_000; return value;})
        .finally(() => {active.delete(work); pending = null;});
    }
    return pending;
  };
  read.stop = () => {stopped = true;};
  read.drain = async () => {while (active.size) await Promise.allSettled([...active]);};
  return read;
}
