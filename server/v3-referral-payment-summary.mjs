import { loadFinalizedV3RewardFunding } from './v3-reward-funding-proof.mjs';
import { v3ReferralEntitlement } from './v3-referral-entitlement.mjs';
import { v3DisbursementId } from './v3-disbursement-id.mjs';
import {financialRecordNetwork} from './financial-network.mjs';
import {assertRpcNetwork,requireSolanaCluster} from '../solana-network.js';
import { loadRowFunding,paymentReceiptLamports } from './v3-batch-funding.mjs';
import {v3PaymentAuthority} from './v3-payment-authority.mjs';
import {checkHistoryFundingBatch,checkHistoryFundingProof} from './v3-history-funding.mjs';

const address = /^[1-9A-HJ-NP-Za-km-z]{32,44}$/;
const signature = /^[1-9A-HJ-NP-Za-km-z]{64,88}$/;

// Public aggregates never include recipients, referral levels or graph edges.
export async function v3ReferralPaymentSummary({ state, connection, cluster,
  loadFunding = loadFinalizedV3RewardFunding, proofCache = new Map(), onVerified = () => {} }) {
  requireSolanaCluster(cluster);
  const candidates = Object.entries(state.v3ReferralPayouts || {}).filter(([, row]) => row?.status === 'finalized');
  if (cluster === 'mainnet-beta' && candidates.length) await assertRpcNetwork(connection,cluster);
  let paid = 0n, count = 0, unavailable = 0;
  const seen = new Set();
  for (let offset = 0; offset < candidates.length; offset += 4) {
    await Promise.all(candidates.slice(offset, offset + 4).map(async ([id, row]) => {
      try {
        const source = row.collectionSignature, launch = state.launches?.[row.mint];
        const collection = state.collections?.[source], settlement = state.v3Settlements?.[source];
        const route = launch?.pumpFeeRoute, plan = settlement?.allocationPlan;
        const entitlement = v3ReferralEntitlement({ settlement, plan, level:row.level });
        if (!financialRecordNetwork(row,cluster,{legacyDevnet:true})
          || !financialRecordNetwork(settlement,cluster,{legacyDevnet:true})
          || !financialRecordNetwork(plan,cluster,{legacyDevnet:true})
          || id !== `${source}:${row.level}` || !signature.test(row.signature || '')
          || !signature.test(settlement?.settlementSignature || '') || !address.test(row.mint || '')
          || !financialRecordNetwork(launch,cluster) || launch.onchainVerified !== true || route?.scope !== 'per-mint-v3'
          || !address.test(route.programId || '') || !address.test(route.initialAuthority || '')
          || collection?.signature !== source || collection.mint !== row.mint || !financialRecordNetwork(collection,cluster)
          || collection.scope !== 'per-mint-v3' || collection.programId !== route.programId
          || collection.status !== 'collected' || collection.onchainVerified !== true
          || settlement?.status !== 'finalized' || settlement.mint !== row.mint
          || settlement.collectionSignature !== source || plan?.status !== 'allocated-not-funded'
          || !entitlement || row.recipient !== entitlement.recipient || String(row.amount) !== entitlement.amount
          || row.category !== row.level + 1 || row.programId !== route.programId || row.balanceDeltaVerified !== true)
          throw new Error('Referral receipt does not match its frozen entitlement.');
        const batch=checkHistoryFundingBatch({state,kind:'referral',row,cluster});
        if(!batch.first)return;
        const cacheKey = JSON.stringify({ cluster, row, route, creator:launch.creatorWallet,
          settlement:settlement.settlementSignature, entitlement });
        let proof = await proofCache.get(cacheKey,proof=>financialRecordNetwork(proof,cluster,{legacyDevnet:true})
          &&proof.signature===row.signature&&proof.recipient===row.recipient&&proof.mint===row.mint
          &&proof.programId===route.programId&&proof.category===row.category&&proof.amount===String(row.amount)
          &&proof.balanceDeltaVerified===true&&address.test(proof.withdrawal||'')&&paymentReceiptLamports(row,proof)!==null);
        if (!proof) {
          const transaction = await connection.getTransaction(row.signature, { commitment:'finalized', maxSupportedTransactionVersion:1 });
          const authority = v3PaymentAuthority(transaction,route.programId);
          if (!address.test(authority || '')) throw new Error('Referral transaction authority unavailable.');
          proof = await loadRowFunding(loadFunding, row, { connection, cluster, transaction, signature:row.signature,
            programId:route.programId, mint:row.mint, authority, creator:launch.creatorWallet,
            initialAuthority:route.initialAuthority, split:route.protocolSplit,
            withdrawalId:v3DisbursementId(`referral-${row.level}`, settlement.settlementSignature),
            category:row.category, amount:row.amount, recipient:row.recipient,
            protectedPolicy:row.protectedPolicy === true, beneficiary:row.level + 3, holderAmount:0n }, row.collectionSignature);
        }
        if (!financialRecordNetwork(proof,cluster,{legacyDevnet:true}) || proof.signature !== row.signature || proof.recipient !== row.recipient
            || proof.mint !== row.mint || proof.programId !== route.programId || proof.category !== row.category
            || proof.amount !== String(row.amount) || proof.balanceDeltaVerified !== true
            || !Number.isSafeInteger(proof.slot) || proof.slot <= 0 || !address.test(proof.withdrawal || ''))
            throw new Error('Finalized referral payment proof unavailable.');
        checkHistoryFundingProof(batch.members,proof);
        const receiptAmount=paymentReceiptLamports(row,proof);
        if(receiptAmount===null)throw new Error('Referral receipt amount is unavailable.');
        if (proofCache.size >= 5_000) proofCache.clear();
        await proofCache.set(cacheKey, proof);
        const identity = `${row.programId}:${proof.withdrawal}`;
        if (!seen.has(identity)) {
          seen.add(identity); paid += BigInt(receiptAmount); count++;
          onVerified({signature:proof.signature,source:'v3-referral',to:proof.recipient,mint:row.mint,
            amountLamports:receiptAmount,actualReceivedLamports:receiptAmount-(proof.feePayer===proof.recipient?proof.feeLamports:0),
            feeLamports:proof.feeLamports,feePayer:proof.feePayer,slot:proof.slot,blockTime:proof.blockTime??null});
        }
      } catch { unavailable++; }
    }));
  }
  return { status:unavailable ? 'partial' : 'verified', paidLamports:String(paid),
    payoutCount:count, checkedCount:candidates.length, unavailableCount:unavailable };
}
