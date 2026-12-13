import {holderFunding} from './v3-reward-funding-records.mjs';
import { createReadCache } from './read-cache.mjs';
import { verifyPayoutReceipt } from './receipt-evidence.mjs';
import { cachedReceiptProof, receiptFingerprint } from './receipt-history.mjs';
import { loadFinalizedV3RewardFunding } from './v3-reward-funding-proof.mjs';
import { v3DisbursementId } from './v3-disbursement-id.mjs';
import { v3ReferralPaymentSummary } from './v3-referral-payment-summary.mjs';
import { dailyPaymentCandidates, dailyPaymentHistory } from './daily-bonus-payment-history.mjs';
import { payoutCoverage } from './payout-coverage.mjs';
import {v3SourceAllocation,residualDisbursementId} from './v3-residual-source.mjs';
import {financialRecordNetwork} from './financial-network.mjs';
import {assertRpcNetwork,requireSolanaCluster} from '../solana-network.js';
import { xScheduleClaims } from './v3-x-claim-batch.mjs';
import { loadRowFunding,paymentReceiptLamports } from './v3-batch-funding.mjs';
import {createPaymentProofCache} from './payment-proof-cache.mjs';
import {v3PaymentAuthority} from './v3-payment-authority.mjs';
import {trackProcessOperation} from './process-lifecycle.mjs';

const ADDRESS = /^[1-9A-HJ-NP-Za-km-z]{32,44}$/;
const SIGNATURE = /^[1-9A-HJ-NP-Za-km-z]{64,88}$/;
const X_HANDLE = /^@?[A-Za-z0-9_]{1,15}$/;
const KINDS = new Set(['creator', 'holder', 'operations', 'x', 'community']);

function verifiedXHandle(state, cluster, mint, obligationId, wallet) {
  const launch = state.launches?.[mint];
  const obligation = state.obligations?.[obligationId];
  const handle = launch?.feeDistribution?.creatorDirected?.recipients?.xAccount;
  if (launch?.onchainVerified !== true || launch.cluster !== cluster || obligation?.mint !== mint
    || !obligation.xUserId || String(launch.xUserId) !== String(obligation.xUserId)
    || !X_HANDLE.test(String(handle || ''))) return null;
  const claim = Object.values(state.claims || {}).find(item => item.obligationId === obligationId
    && item.publicKey === wallet && String(item.xUserId) === String(obligation.xUserId)
    && String(item.xAttestation?.subject) === String(obligation.xUserId));
  return claim ? `@${String(handle).replace(/^@/, '')}` : null;
}

function addressOf(key) {
  if (typeof key === 'string') return key;
  if (key?.pubkey) return addressOf(key.pubkey);
  return key?.toBase58?.() || '';
}

export function verifyAutomaticPayment(schedule, recipient, payment, transaction) {
  if (!KINDS.has(schedule?.kind) || schedule.asset !== 'SOL' || !ADDRESS.test(recipient)
    || payment?.status !== 'paid' || payment.finalized !== true || payment.balanceDeltaVerified !== true
    || !SIGNATURE.test(String(payment.signature || '')) || !/^[1-9]\d*$/.test(String(payment.amount || ''))
    || !transaction || transaction.meta?.err !== null || !transaction.transaction?.signatures?.includes(payment.signature)) return null;
  const amount = Number(payment.amount);
  const keys = [
    ...(transaction.transaction.message?.accountKeys || transaction.transaction.message?.staticAccountKeys || []),
    ...(transaction.meta.loadedAddresses?.writable || []),
    ...(transaction.meta.loadedAddresses?.readonly || []),
  ].map(addressOf);
  const index = keys.indexOf(recipient);
  const pre = transaction.meta.preBalances, post = transaction.meta.postBalances;
  const fee = transaction.meta.fee;
  let recipientRentLamports = 0;
  if (index === 0 && payment.payment) {
    const paymentIndex = keys.indexOf(payment.payment);
    if (paymentIndex <= 0 || !Array.isArray(pre) || !Array.isArray(post)
      || pre[paymentIndex] !== 0 || !Number.isSafeInteger(post[paymentIndex])
      || post[paymentIndex] <= 0) return null;
    recipientRentLamports = post[paymentIndex];
  }
  if (!Number.isSafeInteger(amount) || amount <= 0 || !Number.isSafeInteger(transaction.slot) || transaction.slot <= 0
    || !Array.isArray(pre) || !Array.isArray(post) || pre.length !== post.length || pre.length !== keys.length
    || index < 0 || !Number.isSafeInteger(pre[index]) || !Number.isSafeInteger(post[index])
    || post[index] - pre[index] !== (keys[0] === recipient ? amount - fee - recipientRentLamports : amount)
    || post[index] - pre[index] <= 0 && recipientRentLamports === 0
    || !Number.isSafeInteger(fee) || fee < 0 || !ADDRESS.test(keys[0])) return null;
  return { signature:payment.signature, source:`automatic-${schedule.kind}`, to:recipient,
    amountLamports:amount, actualReceivedLamports:post[index] - pre[index], feeLamports:fee, feePayer:keys[0],
    ...(recipientRentLamports > 0 ? {recipientRentLamports} : {}),
    slot:transaction.slot, blockTime:transaction.blockTime ?? null };
}

export function createPaymentHistoryReader({ readEvidence, rewardsStore, store, connectionFactory, officialGenesis,
  cluster, v3Only = false, loadCreatorPayment = loadFinalizedV3RewardFunding,
  loadReferralPayment = loadFinalizedV3RewardFunding, loadOperationsPayment = loadFinalizedV3RewardFunding }) {
  requireSolanaCluster(cluster);
  const cache = createReadCache({ ttlMs:30_000, maxEntries:1 });
  const proofCache=kind=>createPaymentProofCache({store,cluster,kind});
  const verifiedAutomatic = proofCache('automatic');
  const verifiedReferrals = proofCache('referral');
  const verifiedDaily = proofCache('daily');
  const verifiedDirect = proofCache('direct');
  const rebuild = () => cache('recent', async () => {
    // V3 history verifies its own receipts; a legacy scan must not block it.
    const [evidence, ledger, state] = await Promise.all([
      v3Only ? {} : trackProcessOperation('payment-history-evidence',readEvidence),
      trackProcessOperation('payment-history-reward-ledger',()=>rewardsStore.read()),
      trackProcessOperation('payment-history-core-state',()=>store?.read?.() ?? {}),
    ]);
    const dailySelection = dailyPaymentCandidates(ledger,cluster);
    let daily = {rows:[],checked:dailySelection.checked,
      unavailable:dailySelection.unavailable + dailySelection.candidates.length};
    const verified = !v3Only && evidence.cluster === cluster && evidence.commitment === 'finalized'
      ? evidence.verifiedPayouts || [] : [];
    const recorded = (v3Only ? [] : Object.values(state.payouts || {})).filter(row => row?.cluster === cluster && row.status === 'paid'
      && ['solana-keeper-referral-claim', 'mint-router-settle-mint'].includes(row.source));
    const recentKeys = new Set(verified.map(row => `${row.signature}:${row.to}`));
    const older = recorded.filter(row => !recentKeys.has(`${row.signature}:${row.to}`));
    const candidates = Object.values(ledger.schedules || {}).flatMap(schedule => {
      if (!KINDS.has(schedule.kind) || schedule.asset !== 'SOL'
        || !financialRecordNetwork(schedule,cluster,{legacyDevnet:true})) return [];
      return Object.entries(schedule.payments || {}).map(([recipient, payment]) => ({ schedule, recipient, payment }));
    }).filter(({ schedule, recipient, payment }) => (!v3Only || schedule.kind === 'holder'
      && (schedule.poolIds || []).some(id => id.startsWith('v3:')
        && financialRecordNetwork(holderFunding(state,id.slice(3)),cluster,{legacyDevnet:true})
        && financialRecordNetwork(ledger.rewardPools?.[id],cluster,{legacyDevnet:true})
        && holderFunding(state,id.slice(3))?.status === 'finalized'
        && holderFunding(state,id.slice(3)).balanceDeltaVerified === true
        && ledger.rewardPools?.[id]?.fundingSignature === holderFunding(state,id.slice(3)).signature)
      || v3Only && schedule.kind === 'x'
        && xScheduleClaims(state,schedule).length > 0
        && xScheduleClaims(state,schedule).every(claim => financialRecordNetwork(claim,cluster,{legacyDevnet:true})
          && claim.status === 'paid' && claim.wallet === recipient
          && claim.payment?.signature === payment.signature
          && claim.payment?.finalized === true
          && claim.payment?.balanceDeltaVerified === true))
      && (cluster==='devnet'&&!state.launches?.[schedule.mint] || financialRecordNetwork(state.launches?.[schedule.mint],cluster))
      && KINDS.has(schedule.kind) && ADDRESS.test(recipient)
      && financialRecordNetwork(payment,cluster,{legacyDevnet:true})
      && payment?.status === 'paid' && payment.finalized === true && payment.balanceDeltaVerified === true
      && SIGNATURE.test(String(payment.signature || '')))
      .sort((a, b) => String(b.payment.paidAt || '').localeCompare(String(a.payment.paidAt || '')));
    const creatorCandidates = v3Only ? Object.entries(state.v3CreatorWalletPayout || {})
      .filter(([, row]) => row?.status === 'finalized') : [];
    const operationsCandidates = v3Only ? Object.entries(state.v3OperationsPayout || {})
      .filter(([,row])=>row?.status==='finalized') : [];
    const directCandidates=[...creatorCandidates.map(([source,row])=>[source,row,false]),
      ...operationsCandidates.map(([source,row])=>[source,row,true])];
    const automatic = [];
    const creators = [];
    const olderProofs = [];
    const referralReceipts = [];
    const referralCount = v3Only ? Object.values(state.v3ReferralPayouts || {}).filter(row => row?.status === 'finalized').length : 0;
    let referralSummary = { status:referralCount ? 'unavailable' : 'verified', paidLamports:'0',
      payoutCount:0, checkedCount:referralCount, unavailableCount:referralCount };
    let unavailable = dailySelection.unavailable;
    if (candidates.length || older.length || directCandidates.length || referralCount || dailySelection.candidates.length) {
      try {
        const connection = connectionFactory();
        if (cluster === 'mainnet-beta') await assertRpcNetwork(connection,cluster);
        if (await connection.getGenesisHash() !== await officialGenesis()) throw new Error('Wrong Solana network');
        daily = await dailyPaymentHistory({connection,state,cluster,selection:dailySelection,proofCache:verifiedDaily});
        unavailable += daily.unavailable - dailySelection.unavailable;
        if (v3Only) {
          referralSummary = await v3ReferralPaymentSummary({ state, connection, cluster,
            loadFunding:loadReferralPayment, proofCache:verifiedReferrals,
            onVerified:row=>referralReceipts.push(row) });
          unavailable += referralSummary.unavailableCount;
        }
        let indexed = new Map();
        try {
          indexed = new Map((await store?.readReceiptProofs?.(older.map(row => receiptFingerprint('payouts', row))) || [])
            .map(entry => [entry.key, entry]));
        } catch { /* RPC verification below remains available. */ }
        const additions = [];
        for (let i = 0; i < older.length; i += 4) {
          await Promise.all(older.slice(i, i + 4).map(row => trackProcessOperation('payment-history-legacy-payout',async () => {
            const key = receiptFingerprint('payouts', row);
            let proof = cachedReceiptProof(indexed.get(key), 'payouts', row);
            if (!proof) {
              try {
                const tx = await connection.getTransaction(row.signature, { commitment:'finalized', maxSupportedTransactionVersion:1 });
                proof = verifyPayoutReceipt(row, tx);
                if (proof) additions.push({ key, cluster, commitment:'finalized', proof, verifiedAt:new Date().toISOString() });
              } catch { /* Count unavailable below. */ }
            }
            if (proof) olderProofs.push(proof);
            else unavailable += 1;
          })));
        }
        if (additions.length) {
          try { await store?.writeReceiptProofs?.(additions); }
          catch { /* Verified rows can still be shown for this request. */ }
        }
        for (let i = 0; i < candidates.length; i += 4) {
          await Promise.all(candidates.slice(i, i + 4).map(async ({ schedule, recipient, payment }) => {
            try {
              const key = JSON.stringify({cluster,kind:schedule.kind,asset:schedule.asset,payment,recipient});
              let proof = await verifiedAutomatic.get(key);
              if(proof&&(proof.signature!==payment.signature||proof.to!==recipient||proof.amountLamports!==Number(payment.amount)
                ||proof.source!==`automatic-${schedule.kind}`))proof=null;
              if (!proof) {
                const tx = await connection.getTransaction(payment.signature, { commitment:'finalized', maxSupportedTransactionVersion:1 });
                proof = verifyAutomaticPayment(schedule, recipient, payment, tx);
                if (proof) await verifiedAutomatic.set(key, proof);
              }
              if (proof) {
                const request = schedule.kind === 'x' ? ledger.fundingRequests?.[schedule.sourceId] : null;
                const v3Claim = v3Only ? xScheduleClaims(state,schedule)[0] : null;
                const v3Launch = v3Claim && state.launches?.[schedule.mint];
                const xHandle = v3Only ? v3Launch?.pumpFeeRoute?.scope === 'per-mint-v3'
                  && String(v3Launch.xUserId) === String(v3Claim.xUserId)
                  ? v3Launch.feeDistribution?.creatorDirected?.recipients?.xAccount : null
                  : request?.kind === 'x' && request.mint === schedule.mint
                    && request.recipient === recipient
                    ? verifiedXHandle(state, cluster, schedule.mint, request.obligationId, recipient) : null;
                automatic.push(xHandle ? { ...proof, xHandle } : proof);
              } else unavailable += 1;
            } catch { unavailable += 1; }
          }));
        }
        for (let i = 0; i < directCandidates.length; i += 4) {
          await Promise.all(directCandidates.slice(i, i + 4).map(async ([sourceKey, row,operations]) => {
            try {
              const identity=v3SourceAllocation(state,sourceKey),source=identity.collectionSignature;
              if(identity.residualPlanHash&&(operations||row.residualPlanHash!==identity.residualPlanHash||row.protectedPolicy!==true))
                throw new Error('Residual payment approval differs from its receipt.');
              const launch = state.launches?.[row.mint];
              const collection = state.collections?.[source];
              const settlement = state.v3Settlements?.[source];
              const route = launch?.pumpFeeRoute;
              const amount = Number(row.amount);
              if (!financialRecordNetwork(row,cluster,{legacyDevnet:true})
                || !financialRecordNetwork(settlement,cluster,{legacyDevnet:true})
                || !financialRecordNetwork(identity.allocation,cluster,{legacyDevnet:true})
                || !SIGNATURE.test(String(row.signature || ''))
                || !SIGNATURE.test(String(settlement?.settlementSignature || ''))
                || !ADDRESS.test(String(row.mint || '')) || !ADDRESS.test(String(row.recipient || ''))
                || !Number.isSafeInteger(amount) || amount <= 0
                || row.balanceDeltaVerified !== true || row.category !== (operations?1:0)
                || operations&&row.protectedPolicy!==true
                || row.collectionSignature !== source || !operations&&row.recipient !== launch?.creatorWallet
                || launch?.onchainVerified !== true || !financialRecordNetwork(launch,cluster)
                || route?.scope !== 'per-mint-v3' || !ADDRESS.test(String(route.programId || ''))
                || row.programId !== route.programId || !ADDRESS.test(String(route.initialAuthority || ''))
                || collection?.signature !== source || collection.mint !== row.mint
                || !financialRecordNetwork(collection,cluster) || collection.scope !== 'per-mint-v3'
                || collection.programId !== route.programId || collection.status !== 'collected'
                || collection.onchainVerified !== true || settlement?.status !== 'finalized'
                || settlement.collectionSignature !== source || settlement.mint !== row.mint
                || settlement.allocationPlan?.status !== 'allocated-not-funded'
                || String(operations?identity.allocation.protocol?.operationsLamports:identity.allocation.creatorDirected?.walletLamports) !== String(row.amount))
                throw new Error('Payment lacks a matching V3 allocation');
              const proofKey=JSON.stringify({cluster,sourceKey,row,route,creator:launch.creatorWallet,settlement:settlement.settlementSignature,allocation:identity.allocation});
              let proof=await verifiedDirect.get(proofKey,proof=>financialRecordNetwork(proof,cluster,{legacyDevnet:true})
                &&proof.signature===row.signature&&proof.recipient===row.recipient&&proof.mint===row.mint
                &&proof.programId===route.programId&&proof.category===(operations?1:0)&&proof.amount===String(row.amount)
                &&proof.balanceDeltaVerified===true&&paymentReceiptLamports(row,proof)!==null);
              const transaction = proof ? null : await connection.getTransaction(row.signature, {
                commitment:'finalized', maxSupportedTransactionVersion:1 });
              const feePayer = proof?.feePayer || addressOf(transaction?.transaction?.message?.accountKeys?.[0]
                || transaction?.transaction?.message?.staticAccountKeys?.[0]);
              const authority = proof?.feePayer || v3PaymentAuthority(transaction,route.programId);
              if (!ADDRESS.test(authority)) throw new Error('Missing transaction authority');
              proof ||= await loadRowFunding(operations?loadOperationsPayment:loadCreatorPayment, row, { connection, cluster, transaction, signature:row.signature,
                programId:route.programId, mint:row.mint, authority, creator:launch.creatorWallet,
                initialAuthority:route.initialAuthority,
                withdrawalId:identity.residualPlanHash?residualDisbursementId('creator-wallet',settlement.settlementSignature,identity.residualPlanHash)
                  :v3DisbursementId(operations?'operations':'creator-wallet', settlement.settlementSignature),
                category:operations?1:0, amount:row.amount, recipient:row.recipient, split:route.protocolSplit,
                protectedPolicy:row.protectedPolicy===true,beneficiary:operations?3:0,holderAmount:0n }, source);
              if (!financialRecordNetwork(proof,cluster,{legacyDevnet:true}) || proof.signature !== row.signature || proof.recipient !== row.recipient
                || proof.mint !== row.mint || proof.programId !== route.programId
                || proof.category !== (operations?1:0) || proof.amount !== String(row.amount)
                || proof.balanceDeltaVerified !== true || !Number.isSafeInteger(proof.slot)
                || proof.slot <= 0 || proof.feePayer !== feePayer
                || !Number.isSafeInteger(proof.feeLamports) || proof.feeLamports < 0)
                throw new Error('Creator payment proof does not match');
              const receiptAmount=paymentReceiptLamports(row,proof);
              if(receiptAmount===null)throw new Error('Payment receipt amount is unavailable.');
              await verifiedDirect.set(proofKey,proof);
              creators.push({ signature:row.signature, source:operations?'v3-operations':'v3-creator-wallet', to:row.recipient,
                mint:row.mint, amountLamports:receiptAmount, actualReceivedLamports:receiptAmount-(proof.feePayer===row.recipient?proof.feeLamports:0),
                feeLamports:proof.feeLamports, feePayer,
                slot:proof.slot, blockTime:proof.blockTime ?? null });
            } catch { unavailable += 1; }
          }));
        }
      } catch { unavailable += candidates.length + older.length + directCandidates.length + referralCount + dailySelection.candidates.length; }
    }
    const recordedX = new Map((v3Only ? [] : Object.values(state.payouts || {}))
      .filter(row => row?.source === 'mint-router-settle-mint' && row.status === 'paid' && row.cluster === cluster)
      .map(row => [`${row.signature}:${row.to}`, row]));
    const attributed = [...verified, ...olderProofs].map(proof => {
      if (proof.source !== 'mint-router-settle-mint') return proof;
      const record = recordedX.get(`${proof.signature}:${proof.to}`);
      const xHandle = record && Number(record.amountLamports) === proof.amountLamports
        ? verifiedXHandle(state, cluster, record.mint, record.obligationId, proof.to) : null;
      return xHandle ? { ...proof, xHandle } : proof;
    });
    const rows = [...new Map([...attributed, ...automatic, ...creators, ...daily.rows, ...referralReceipts].filter(row =>
      ADDRESS.test(String(row.to || '')) && SIGNATURE.test(String(row.signature || ''))
      && Number.isSafeInteger(row.actualReceivedLamports)
      && Number.isSafeInteger(row.amountLamports)&&row.amountLamports>0
      && Number.isSafeInteger(row.recipientRentLamports??0)&&(row.recipientRentLamports??0)>=0
      && BigInt(row.actualReceivedLamports)===BigInt(row.amountLamports)-(row.feePayer===row.to
        &&Number.isSafeInteger(row.feeLamports)?BigInt(row.feeLamports)+BigInt(row.recipientRentLamports??0):0n)
      && (row.feeLamports === null || Number.isSafeInteger(row.feeLamports) && row.feeLamports >= 0)
      && ADDRESS.test(String(row.feePayer || '')))
      .map(row => [`${row.signature}:${row.to}`, row])).values()]
      .sort((a, b) => Number(b.blockTime || 0) - Number(a.blockTime || 0) || b.slot - a.slot);
    const recordedReceipts = [
      ...candidates.map(({recipient,payment})=>({to:recipient,signature:payment.signature,paymentAccount:payment.payment})),
      ...directCandidates.map(([,row])=>({to:row.recipient,signature:row.signature})),
      ...Object.values(ledger.dailyBonusSnapshots || {}).flatMap(row=>Object.values(row.payouts || {})
        .flatMap(payout=>Object.entries(payout.payments || {}).filter(([,payment])=>payment?.finalized === true)
          .map(([to,payment])=>({to,signature:payment.signature,paymentAccount:payment.payment})))),
      ...Object.values(state.v3ReferralPayouts || {}).filter(row=>row?.status === 'finalized')
        .map(row=>({to:row.recipient,signature:row.signature})),
    ];
    return { cluster, commitment:'finalized', status:unavailable || !v3Only && evidence.status === 'unavailable' ? 'partial' : 'onchain-indexed',
      ...(v3Only ? {payoutCoverage:payoutCoverage(recordedReceipts,rows)} : {}),
      verifiedPayouts:rows, checkedAutomatic:candidates.length, checkedCreator:creatorCandidates.length,
      checkedOperations:operationsCandidates.length, checkedReferral:referralCount,
      checkedDaily:daily.checked, dailyBonusSummary:{status:daily.unavailable ? 'partial' : 'verified',
        payoutCount:daily.rows.length, paidLamports:String(daily.rows.reduce((sum,row)=>sum+BigInt(row.amountLamports),0n)),
        receivedLamports:String(daily.rows.reduce((sum,row)=>sum+BigInt(row.actualReceivedLamports),0n))},
      ...(v3Only ? { referralSummary } : {}),
      unavailablePayouts:unavailable, generatedAt:new Date().toISOString(),
      note:'Amounts show verified recipient balance changes. A receiver paying transaction fees and payment-account rent can have a net debit despite receiving a gross reward.' };
  });
  return serveLatest(rebuild, { refreshAfterMs: 30_000 });
}

// A rebuild re-checks receipts on Solana and can take tens of seconds. After
// the first build, callers get the latest result at once while one background
// rebuild replaces it; a failed rebuild keeps the previous result.
export function serveLatest(load, { refreshAfterMs, now = Date.now } = {}) {
  let latest, builtAt = 0, pending = null;
  const refresh = () => pending ||= trackProcessOperation('payment-history-rebuild',()=>Promise.resolve().then(load))
    .then(result => { latest = result; builtAt = now(); return result; })
    .finally(() => { pending = null; });
  return () => {
    if (latest === undefined) return refresh();
    if (now() - builtAt >= refreshAfterMs) refresh().catch(() => {});
    return Promise.resolve(latest);
  };
}
