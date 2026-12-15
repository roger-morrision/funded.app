import {currentV3ProductCollections, v3ProductEvidenceFacts, V3_PRODUCT_EVIDENCE_SCOPE} from './v3-product-evidence.mjs';
import {requireV3PaymentHistory} from './payment-history.mjs';
import {PAYOUT_COVERAGE_SCOPE} from './payout-coverage.mjs';

const exact = value => /^(0|[1-9]\d*)$/.test(String(value)) ? BigInt(value) : null;
const numeric = value => value === null || value > BigInt(Number.MAX_SAFE_INTEGER) ? null : Number(value);
const total = (rows, field) => rows.reduce((sum,row)=>sum+BigInt(row[field]),0n);

export function analyticsReceiptTotals(state, evidence, cluster, history = null) {
  const facts = v3ProductEvidenceFacts(evidence,state,cluster);
  const recorded = facts?.records || currentV3ProductCollections(state,cluster);
  const collections = facts?.collections || [], allocations = facts?.allocations || [];
  const available = facts?.programVerified && (collections.length > 0 || recorded.length === 0);
  const allocationAvailable = available && allocations.length === recorded.length;
  const payments = requireV3PaymentHistory(history,{cluster});
  const coverage = payments?.commitment === 'finalized' && payments.payoutCoverage?.scope === PAYOUT_COVERAGE_SCOPE
    && ['verified','partial'].includes(payments.payoutCoverage.status) ? payments.payoutCoverage : null;
  const referral = payments?.commitment === 'finalized'
    && ['verified','partial'].includes(payments.referralSummary?.status) ? payments.referralSummary : null;
  const amounts = {
    recordedCollectedLamports:total(recorded,'collectedLamports'),
    collectedLamports:available ? total(collections,'collectedLamports') : null,
    grossCreatorFeeLamports:allocationAvailable ? total(allocations,'grossLamports') : null,
    buybackAccruedLamports:allocationAvailable
      ? allocations.reduce((sum,row)=>sum+BigInt(row.protocol.buybackLamports),0n) : null,
    finalizedPaidLamports:coverage ? exact(coverage.verifiedTotalLamports) : null,
    referralPaidLamports:referral ? exact(referral.paidLamports) : null,
  };
  const numbers = Object.fromEntries(Object.entries(amounts).map(([key,value])=>[key,numeric(value)]));
  const precisionUnavailableFields = Object.keys(amounts).filter(key=>amounts[key] !== null && numbers[key] === null);
  const status = !available ? 'unavailable' : recorded.length === 0 ? 'no-records'
    : collections.length === recorded.length ? 'indexed' : 'partial';
  return {status, precisionStatus:precisionUnavailableFields.length ? 'overflow' : 'safe', precisionUnavailableFields,
    exactLamports:Object.fromEntries(Object.entries(amounts).map(([key,value])=>[key,value === null ? null : String(value)])),
    receiptCommitment:'finalized', receiptScope:V3_PRODUCT_EVIDENCE_SCOPE,
    recordedCollections:recorded.length, recordedCollectedLamports:numbers.recordedCollectedLamports,
    collections:available ? collections.length : null, settlements:allocationAvailable ? allocations.length : null,
    allocationStatus:allocationAvailable ? 'native-verified' : 'unavailable',
    grossCreatorFees:numbers.grossCreatorFeeLamports === null ? null : numbers.grossCreatorFeeLamports/1_000_000_000,
    collectedLamports:numbers.collectedLamports,
    buybackAccrued:numbers.buybackAccruedLamports === null ? null : numbers.buybackAccruedLamports/1_000_000_000,
    finalizedPaidLamports:numbers.finalizedPaidLamports, referralPaidLamports:numbers.referralPaidLamports,
    referralPayoutCount:referral?.payoutCount ?? null, recordedPayouts:coverage?.recorded ?? null,
    verifiedPayoutCount:coverage?.verified ?? null, payoutEvidenceAt:payments?.generatedAt || null};
}
