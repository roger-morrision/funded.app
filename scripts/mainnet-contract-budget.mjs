// Exact candidate sizing and public balance only. Never loads a signer or sends.
import assert from 'node:assert/strict';
import {writeFile} from 'node:fs/promises';
import {validateCandidateSelection,observeDeploymentFunding} from './mainnet-candidate-observation.mjs';
import {estimateProgram} from './estimate-program-deploy-cost.mjs';

const amount=value=>typeof value==='string'&&/^(0|[1-9]\d*)$/.test(value)&&BigInt(value)<=18446744073709551615n;
const fields=['feeAllowanceLamports','retryAllowanceLamports','initializationBudgetLamports',
  'lookupTableBudgetLamports','liquidityBudgetLamports','canaryBudgetLamports'];
const ceiling=15000000000n; // Owner's 6 December total funding ceiling, including reserve.

export async function quoteSelectedMainnetBudget({candidate,plan,binary,connection,maximumFundingLamports,
  budgets={},now=()=>new Date()}) {
  validateCandidateSelection({candidate,plan,binary});
  candidate=structuredClone(candidate);plan=structuredClone(plan);binary=Buffer.from(binary);budgets=structuredClone(budgets);
  assert(amount(maximumFundingLamports)&&BigInt(maximumFundingLamports)>0n
    &&BigInt(maximumFundingLamports)<=ceiling,'Explicit funding ceiling must be positive and at most the accepted 15 SOL.');
  assert(amount(plan.minimumOperatingReserveLamports)&&BigInt(plan.minimumOperatingReserveLamports)>=3000000000n,
    'The protected operating reserve must be at least 3 SOL.');
  for(const key of Object.keys(budgets))assert(fields.includes(key),`Unknown budget field: ${key}`);
  for(const key of fields)assert(budgets[key]==null||amount(budgets[key]),`Invalid ${key}.`);
  assert(connection,'A read-only Mainnet RPC connection is required.');
  const base={schemaVersion:1,checkedAt:now().toISOString(),cluster:'mainnet-beta',
    scope:'selected-candidate-public-rent-and-funding-not-release-admission',
    candidate:{sourceRevision:candidate.sourceRevision,contractTree:candidate.contractTree,
      programId:candidate.programId,binary:{...candidate.binary}},
    ready:false,deployEligible:false,mainnetActivationAuthorized:false,finalTransactionFeesVerified:false,
    transactionsSigned:0,transactionsSubmitted:0};
  const observation=await observeDeploymentFunding({connection,candidate,plan});
  if(observation.status!=='observed')return {...base,status:'unavailable',observation,funding:null};
  const locked=BigInt(observation.lockedRentLamports),buffer=BigInt(observation.bufferRentLamports);
  const rentPeak=locked>buffer?locked:buffer,reserve=BigInt(plan.minimumOperatingReserveLamports);
  const missingEstimates=fields.filter(key=>budgets[key]==null);
  const known=rentPeak+reserve+fields.reduce((sum,key)=>sum+BigInt(budgets[key]??0),0n);
  const cap=BigInt(maximumFundingLamports),payer=BigInt(observation.balanceLamports);
  const complete=missingEstimates.length===0;
  const minimumEstimatedUploadFees=BigInt(estimateProgram({name:'selected-candidate',bytes:binary.length}).feeLamports);
  const feeAllowanceAdequate=budgets.feeAllowanceLamports==null?null:BigInt(budgets.feeAllowanceLamports)>=minimumEstimatedUploadFees;
  const status=known>cap?'over-funding-ceiling':feeAllowanceAdequate===false?'insufficient-fee-allowance':!complete?'incomplete'
    :payer<known?'payer-underfunded':'estimated-within-ceiling';
  return {...base,status,observation,
    rent:{programRentLamports:observation.programRentLamports,programDataRentLamports:observation.programDataRentLamports,
      bufferRentLamports:observation.bufferRentLamports,lockedRentLamports:String(locked),
      samePayerDeploymentPeakBeforeFeesLamports:String(rentPeak),
      model:'Fresh Loader-v3, exact allocation, same payer reuses refunded buffer funding; no abandoned buffers or upgrades included.'},
    funding:{maximumFundingLamports,protectedOperatingReserveLamports:String(reserve),
      budgets:Object.fromEntries(fields.map(key=>[key,budgets[key]??null])),missingEstimates,
      knownFundingIncludingReserveLamports:String(known),completeFundingLamports:complete?String(known):null,
      completeFundingWithinCeiling:complete?known<=cap:null,payerCoversCompleteFunding:complete?payer>=known:null,
      remainingUnderCeilingLamports:complete?String(cap-known):null,
      minimumEstimatedUploadFeeLamports:String(minimumEstimatedUploadFees),feeAllowanceAdequate},
    remaining:['Exact deployment/setup/LUT/canary messages, fee quotes and bounded retries must be reviewed before signing.',
      'Public balance and rent observations are separate reads, not an atomic bank or a funding guarantee.',
      'Release, custody, deployed ProgramData, canary and activation admission remain separate.']};
}

export function writeBudgetQuote(path,report) {
  return writeFile(path,JSON.stringify(report,null,2)+'\n',{flag:'wx'});
}
