import { PublicKey } from '@solana/web3.js';
import { bondingCurvePda } from '@pump-fun/pump-sdk';
import { canonicalPumpPoolPda, getPumpAmmProgram } from '@pump-fun/pump-swap-sdk';
import { NATIVE_MINT } from '@solana/spl-token';
import { deriveMintRouterV3, deriveMintPolicyV3 } from '../mint-router-v3.js';
import {assertBonusRpc} from './daily-bonus-network.mjs';
import { dailyBonusTradeRows, readDailyBonusTradeRows } from './daily-bonus-evidence.mjs';
import { verifyV3PumpCollection } from './v3-collection-proof.mjs';
import { loadFinalizedV3Settlement } from './v3-settlement-proof.mjs';
import { dailyBonusWindow, bonusHash } from './daily-bonus.mjs';
import { dailyBonusSettlementReferences, finalizedBonusSettlementSources } from './daily-bonus-settlements.mjs';
import {deriveAgencyPolicyV3} from '../agency-mint-router-v3.js';
import {BONUS_EVIDENCE_COVERAGE_VERSION} from './daily-bonus-evidence-version.mjs';
import {assertSolQuotedBonusLaunches} from './daily-bonus-quote-gate.mjs';
import {provisionalBonusWindow} from './daily-bonus-schedule.mjs';
import {bonusReferralFields,assertReferralScoring,readBonusReferralTrades} from './daily-bonus-referrals.mjs';
import {requireGenerationBoundaryAdmission} from './devnet-generation-financial-boundary.mjs';
import {requireGenerationDailySources,assertGenerationDailyObservation} from './devnet-generation-daily-boundary.mjs';

const signature = /^[1-9A-HJ-NP-Za-km-z]{64,88}$/;
const launchFingerprint = row => bonusHash({ mint:row.mint, creator:row.creatorWallet,
  createdTimestamp:row.createdTimestamp, route:row.pumpFeeRoute, policy:row.feeDistribution });

// Checkpoints survive restarts. Work limits bound each tick, never the UTC day's coverage.
export function createDailyBonusEvidenceIndex({ rewardStore, pageSize = 100,
  pagesPerTick = 64, transactionsPerTick = 128, verifyCollection = verifyV3PumpCollection,
  loadSettlement = loadFinalizedV3Settlement, decodeTrade = dailyBonusTradeRows, completeReceipt,
  verifyQuotes=assertSolQuotedBonusLaunches,store,generation,observation }) {
  const running = new Map();
  async function read({ connection, state, programId, day, now, qaMints, cluster='devnet', eligibilityBasis='collection-time-v1', provisional=false, window:liveWindow,referralScoring,skipAppReferralTrades=false }) {
    requireGenerationBoundaryAdmission(generation);
    assertReferralScoring(referralScoring);
    if(!['collection-time-v1','settlement-time-v1'].includes(eligibilityBasis))throw new Error('Unknown bonus eligibility basis.');
    const settlementTime=eligibilityBasis==='settlement-time-v1',indexBucket=settlementTime?'dailyBonusSettlementIndexes':'dailyBonusIndexes';
    const window = provisional ? provisionalBonusWindow(day,now,liveWindow) : dailyBonusWindow(day, now);
    if(provisional && !rewardStore.provisionalOnly)throw new Error('Live bonus evidence requires an isolated provisional index.');
    if(provisional)await assertGenerationDailyObservation({generation,observation,checkpointStore:rewardStore});
    await assertBonusRpc(connection,cluster,{window});
    const finalizedSlot = await connection.getSlot('finalized');
    const finalizedTime = await connection.getBlockTime(finalizedSlot);
    if (!Number.isSafeInteger(finalizedTime) || finalizedTime < window.end)
      return { complete:false, day, reason:'Waiting for the finalized UTC cutoff.' };
    const saved = (await rewardStore.read())[indexBucket]?.[day];
    const job = saved ? structuredClone(saved) : { version:1, programId, cluster, day, revision:0,
      cutoffSlot:finalizedSlot, mints:{}, routes:{}, trades:{}, collections:{}, verifiedCollections:{} };
    if (job.version !== 1 || job.programId !== programId || (job.cluster||'devnet')!==cluster) throw new Error('Daily bonus index network or program changed.');
    job.settlements ||= {};
    if(settlementTime&&job.settlementDetectionVersion!==BONUS_EVIDENCE_COVERAGE_VERSION){
      // Re-read only settlement routes. Preserve source proofs, trade coverage,
      // frozen snapshots and every existing payment/assignment.
      for(const [id,route] of Object.entries(job.routes))if(route.kind==='settlements')job.routes[id]={
        mint:route.mint,kind:route.kind,address:route.address,complete:false,before:null,
        previousSlot:Number.MAX_SAFE_INTEGER,pending:[],seen:{}};
      job.settlementDetectionVersion=BONUS_EVIDENCE_COVERAGE_VERSION;
    }
    const launches = Object.values(state.launches || {}).filter(row => row.onchainVerified === true
      && row.cluster === cluster && row.pumpFeeRoute?.scope === 'per-mint-v3'
      && row.pumpFeeRoute.programId === programId && row.pumpFeeRoute.verified === true
      && (!window.qa || qaMints === '*' || qaMints?.includes(row.mint))
      && Number.isSafeInteger(row.createdTimestamp) && row.createdTimestamp < window.end)
      .sort((a,b) => a.mint.localeCompare(b.mint));
    if(!provisional)await requireGenerationDailySources({generation,store,rewardStore,sources:[...launches,...Object.values(job.collections),...Object.values(job.verifiedCollections).map(row=>row.value)],operation:'fund',intentId:`daily-bonus:${day}:index`,intent:{day,programId,cluster}});
    await verifyQuotes({ connection, launches });
    const byMint = new Map(launches.map(row => [row.mint,row]));
    const finish=async evidence=>{
      if(skipAppReferralTrades)return evidence;
      const app=await readBonusReferralTrades({connection,state,cluster,window,mints:new Set(byMint.keys()),referralScoring,generation});
      return app.complete===false?app:{...evidence,...app};
    };
    for (const mint of Object.keys(job.mints)) if (!byMint.has(mint))
      throw new Error('An indexed daily bonus launch disappeared; reconcile its evidence.');
    for (const launch of launches) {
      const fingerprint = launchFingerprint(launch);
      if (job.mints[launch.mint] && job.mints[launch.mint] !== fingerprint)
        throw new Error('An indexed daily bonus launch policy changed.');
      job.mints[launch.mint] = fingerprint;
      const mint = new PublicKey(launch.mint);
      for (const [kind,address] of [['curve',bondingCurvePda(mint)],
        ['pool',canonicalPumpPoolPda(mint,NATIVE_MINT)],
        [settlementTime?'settlements':'collections',settlementTime?(launch.pumpFeeRoute.protocolSplit?.agencyPercent!==undefined?deriveAgencyPolicyV3:deriveMintPolicyV3)(programId,mint).address:deriveMintRouterV3(programId,mint).address]]) {
        const id = `${launch.mint}:${kind}`;
        job.routes[id] ||= { mint:launch.mint, kind, address:address.toBase58(), complete:false,
          before:null, previousSlot:Number.MAX_SAFE_INTEGER, pending:[], seen:{} };
      }
    }
    let pages = 0, transactions = 0;
    const coder = getPumpAmmProgram(connection).coder.events;
    const persist = async () => {
      const expectedRevision = job.revision;
      await rewardStore.transaction(ledger => {
        ledger[indexBucket] ||= {};
        if ((ledger[indexBucket][day]?.revision || 0) !== expectedRevision)
          throw new Error('Daily bonus index changed concurrently; resume its latest checkpoint.');
        job.revision = expectedRevision + 1;
        ledger[indexBucket][day] = structuredClone(job);
      });
    };
    try{for (const route of Object.values(job.routes)) {
      while (!route.complete && transactions < transactionsPerTick) {
        if (!route.pending.length) {
          if (pages >= pagesPerTick) break;
          const refs = await connection.getSignaturesForAddress(new PublicKey(route.address),
            { limit:pageSize, ...(route.before ? { before:route.before } : {}) }, 'finalized');
          pages++;
          if (!Array.isArray(refs) || refs.length > pageSize) throw new Error('Invalid daily bonus index page.');
          let previousSlot = route.previousSlot;
          const pageSeen = new Set();
          for (const ref of refs) {
            if (!signature.test(ref.signature || '') || route.seen[ref.signature] || pageSeen.has(ref.signature)
              || !Number.isSafeInteger(ref.slot) || ref.slot < 1 || ref.slot > previousSlot
              || ref.confirmationStatus !== 'finalized' || !Number.isSafeInteger(ref.blockTime))
              throw new Error('Daily bonus history has a duplicate, ordering or finality gap.');
            previousSlot = ref.slot;
            pageSeen.add(ref.signature);
          }
          route.previousSlot = previousSlot;
          for (const id of pageSeen) route.seen[id] = true;
          route.pending = refs.map(ref => ({ ...ref }));
          route.endAfterPage = refs.length < pageSize || refs.some(ref => ref.blockTime < window.start);
          route.nextBefore = refs.at(-1)?.signature || route.before;
          if (!refs.length) { route.complete = true; break; }
        }
        while (route.pending.length && transactions < transactionsPerTick) {
          const ref = route.pending[0];
          if (!ref.err && ref.slot <= job.cutoffSlot && ref.blockTime >= window.start && ref.blockTime < window.end) {
            let tx;
            try { tx = await connection.getTransaction(ref.signature, { commitment:'finalized', maxSupportedTransactionVersion:1 }); }
            catch (error) { await persist(); throw error; }
            transactions++;
            if (!tx || tx.slot !== ref.slot || tx.blockTime !== ref.blockTime || tx.meta?.err !== null
              || tx.transaction?.signatures?.[0] !== ref.signature) {
              await persist(); throw new Error('Daily bonus indexed transaction proof is unavailable.');
            }
            if(route.kind==='settlements'){
              const claims=dailyBonusSettlementReferences(tx,{programId,mint:route.mint,policy:route.address});
              if(claims.length>1)throw new Error('A bonus index transaction contains multiple settlement sources.');
              if(claims.length)job.settlements[ref.signature]={mint:route.mint,signature:ref.signature,
                blockTime:ref.blockTime,slot:ref.slot,...claims[0]};
            } else if (route.kind === 'collections') {
              const proof = await verifyCollection({ transaction:tx, signature:ref.signature, programId, mint:route.mint });
              if (proof) job.collections[ref.signature] = { mint:route.mint, signature:ref.signature,
                blockTime:ref.blockTime, slot:ref.slot, amountLamports:String(proof.expectedLamports),
                claimId:Buffer.from(proof.claimId).toString('hex') };
            } else {
              const mint = new PublicKey(route.mint), pool = canonicalPumpPoolPda(mint,NATIVE_MINT);
              try {
                const rows = await readDailyBonusTradeRows({ connection, cluster, transaction:tx, reference:ref,
                  mint, pool, decodePoolEvent:coder.decode.bind(coder), decodeTrade, completeReceipt });
                for (const row of rows) job.trades[`${row.signature}:${row.logIndex}:${row.mint}`] = row;
              } catch (error) {
                // Keep the verified prefix and leave this exact receipt pending.
                // A provider gap must not force every subsequent tick to rescan it.
                await persist(); throw error;
              }
            }
          }
          route.pending.shift();
        }
        if (!route.pending.length) {
          route.before = route.nextBefore;
          route.complete = route.endAfterPage;
        }
      }
    }
    }catch(error){await persist();throw error;}
    const progress = { routes:Object.keys(job.routes).length,
      completedRoutes:Object.values(job.routes).filter(row => row.complete).length,
      indexedTrades:Object.keys(job.trades).length, indexedCollections:Object.keys(job.collections).length };
    if (progress.completedRoutes !== progress.routes) {
      await persist(); return { complete:false, day, reason:'Indexing finalized history.', progress };
    }
    if(settlementTime){
      const result=await finalizedBonusSettlementSources({job,state,byMint,programId,connection,cluster,verifyCollection,loadSettlement,remainingReads:transactionsPerTick-transactions,referralScoring});
      await persist();
      if(!result.complete)return {complete:false,day,reason:result.reason,progress};
      return finish({complete:true,eligibilityBasis,collections:result.collections,trades:Object.values(job.trades),
        coverage:launches.map(row=>({mint:row.mint,complete:true,routes:2,settlementHistoryComplete:true}))});
    }
    const collections = [];
    let waiting = null;
    for (const row of Object.values(job.collections)) {
      const launch = byMint.get(row.mint), recorded = state.collections?.[row.signature];
      const settled = state.v3Settlements?.[row.signature];
      if (!recorded || settled?.status !== 'finalized') { waiting = 'Waiting for indexed collections and creator-signed settlements.'; break; }
      if (recorded.signature !== row.signature || recorded.mint !== row.mint || recorded.scope !== 'per-mint-v3' || recorded.cluster !== cluster
        || recorded.programId !== programId || recorded.status !== 'collected' || recorded.onchainVerified !== true
        || recorded.attribution !== 'mint-verified' || String(recorded.collectedLamports) !== row.amountLamports
        || recorded.claimId !== row.claimId || settled.mint !== row.mint || settled.collectionSignature !== row.signature
        || !Array.isArray(settled.referralUpline))
        throw new Error('Indexed daily bonus collection conflicts with its recorded attribution.');
      const fingerprint = bonusHash({ row, settled,...(referralScoring?{referralScoring}:{}) });
      let proved = job.verifiedCollections[row.signature];
      if (proved?.fingerprint !== fingerprint) {
        if (transactions >= transactionsPerTick) { waiting = 'Verifying finalized settlement coverage.'; break; }
        const proof = await loadSettlement({ connection, cluster, signature:settled.settlementSignature,
          programId, mint:row.mint, authority:launch.pumpFeeRoute.initialAuthority, creator:launch.creatorWallet,
          claimId:Buffer.from(row.claimId,'hex'), expectedLamports:row.amountLamports, split:launch.pumpFeeRoute.protocolSplit });
        transactions++;
        if (!proof) { waiting = 'Waiting for finalized settlement proof.'; break; }
        const referrer = settled.referralUpline[0] || null;
        if (referrer === launch.creatorWallet) throw new Error('Daily bonus self-referral is invalid.');
        proved = job.verifiedCollections[row.signature] = { fingerprint, value:{ ...row,
          settlementSignature:settled.settlementSignature, creator:launch.creatorWallet, referrer,
          ...bonusReferralFields(settled.referralUpline,launch.creatorWallet,referralScoring),
          finalized:true, communityLamports:String(proof.categoryLamports[5]),
          dailyBonusVersion:launch.feeDistribution?.fixedFunded?.communityRewards?.dailyBonus?.version || null } };
      }
      collections.push(proved.value);
    }
    await persist();
    if (waiting) return { complete:false, day, reason:waiting, progress };
    return finish({ complete:true, collections, trades:Object.values(job.trades),
      coverage:launches.map(row => ({ mint:row.mint, complete:true, routes:2, collectionHistoryComplete:true })) });
  }
  return args => {
    const id = `${args.cluster||'devnet'}:${args.programId}:${args.day}:${args.eligibilityBasis||'collection-time-v1'}:${args.referralScoring||'direct-v1'}:${Boolean(args.skipAppReferralTrades)}`;
    if (!running.has(id)) running.set(id, read(args).finally(() => running.delete(id)));
    return running.get(id);
  };
}
