import {agencySelectionMask} from '../agency-mint-router-v3.js';
import {validateAgencyRules} from '../config/agency-rules.js';
import {allocationAuditHash} from './allocation-audit-hash.mjs';
const FRESH_MS=180000,STALE_LIMIT_MS=24*3600000;
const exact=value=>typeof value==='string'&&/^(0|[1-9]\d{0,19})$/.test(value)&&BigInt(value)<=0xffffffffffffffffn;
function verifiedHistoricalExecution(row,programId){
  try{return row?.status==='finalized'&&row.intent?.cluster==='devnet'&&row.intent.programId===programId
    &&/^[a-f0-9]{64}$/.test(String(row.intent.approvedHash||''))
    &&allocationAuditHash(row.intent)===row.intentHash&&allocationAuditHash(row.evidence)===row.evidenceHash
    &&row.proof?.finalized===true&&row.proof.balanceDeltaVerified===true
    &&row.proof.vaultDebitVerified===true&&row.proof.burnInstructionVerified===true
    &&row.proof.agencyPolicy===true&&row.proof.category===7&&row.proof.agent===row.intent.agent
    &&row.proof.sourceMint===row.intent.mint&&row.proof.fundedMint===row.intent.mint
    &&row.proof.signature===row.signature;}
  catch{return false;}
}
function savedMilestone(row){
  if(![1,2].includes(row.intent?.agent))return null;
  try{
    const execution=row.evidence?.agencyExecution;
    if(!execution||execution.agent!==row.intent.agent||row.proof.agent!==row.intent.agent
      ||row.proof.sourceMint!==row.intent.mint||row.proof.agencyPolicy!==true
      ||row.proof.burnInstructionVerified!==true||row.proof.vaultDebitVerified!==true
      ||execution.pool&&execution.pool!==row.proof.pool
      ||row.evidence.observation&&row.evidence.observation.mint!==row.intent.mint
      ||row.proof.category!==7||allocationAuditHash(row.intent)!==row.intentHash
      ||allocationAuditHash(row.evidence)!==row.evidenceHash)return null;
    return validateAgencyRules(execution.rules).marketCapUsd[row.intent.agent-1];
  }catch{return null;}
}
export function agencyPublicSummary({state,programId,approvedHash,build,mint=null,now=Date.now()}){
  const launches=Object.values(state.launches||{}).filter(launch=>(!mint || launch.mint===mint) && launch.cluster==='devnet'
    &&launch.onchainVerified===true&&launch.pumpFeeRoute?.programId===programId&&Number.isFinite(launch.pumpFeeRoute.protocolSplit?.agencyPercent));
  let paid=0n,spent=0n;
  const rows=launches.map(launch=>{
    const identity={mint:launch.mint,name:launch.name||launch.symbol||launch.mint,symbol:launch.symbol||null,selectedAgents:launch.marketingAgency?.selectedAgents||[]};
    const row=state.adminSettings?.agencyBudgets?.[launch.mint],age=now-Date.parse(row?.checkedAt);
    if(!row?.verified||row.programId!==programId||row.approvedHash!==approvedHash
      ||row.scope!=='finalized-pump-sources-and-agency-vault'||!Number.isSafeInteger(row.slot)||row.slot<1
      ||!/^[a-f0-9]{64}$/.test(row.policyFingerprint)||!Number.isFinite(age)||age<0||age>STALE_LIMIT_MS
      ||!exact(row.paidLamports)||!exact(row.spentLamports)||BigInt(row.spentLamports)>BigInt(row.paidLamports)
      ||row.selectedMask!==agencySelectionMask(launch.marketingAgency?.selectedAgents||[]))return{...identity,status:'awaiting-fresh-finalized-snapshot'};
    // The worker checks coins in turn, so most coins' last check is older than the fresh
    // window. Their last verified check is still shown, marked stale with its age; only
    // fresh checks from this build count toward the funded and spent totals.
    if(row.build!==build||age>FRESH_MS)return{...row,...identity,status:'worker-snapshot-stale',ageSeconds:Math.floor(age/1000)};
    paid+=BigInt(row.paidLamports);spent+=BigInt(row.spentLamports);
    return{...row,...identity,status:'worker-verified-snapshot'};
  });
  const complete=rows.length>0&&rows.every(row=>row.status==='worker-verified-snapshot');
  // An upgrade changes the current ProgramData hash, but does not erase finalized
  // receipts signed under the previously approved bytes of this same program.
  const history=Object.values(state.v3AgencyExecutions||{}).filter(row=>(!mint || row.intent?.mint===mint)
    &&verifiedHistoricalExecution(row,programId)).map(row=>({mint:row.intent.mint,agent:row.intent.agent,
      approvedProgramDataSha256:row.intent.approvedHash,
      signature:row.signature,finalizedAt:row.proof.burnedAt||row.finalizedAt,slot:row.proof.slot,amountLamports:row.proof.amount||row.proof.spentLamports,
      ownCoinBurnVerified:row.proof.fundedMint===row.intent.mint && row.proof.sourceMint===row.intent.mint
        && row.proof.agent===row.intent.agent && row.proof.category===7 && row.proof.agencyPolicy===true
        && row.proof.burnInstructionVerified===true && row.proof.vaultDebitVerified===true && exact(row.proof.burnedBaseUnits),
      burnedBaseUnits:row.proof.burnedBaseUnits||null,postUrl:row.proof.post?.url||null,
      observedMarketCapUsdMicros:savedMilestone(row) != null ? row.evidence.agencyExecution.marketCapUsdMicros?.toString() : null,
      savedMarketCapUsd:savedMilestone(row),status:'worker-recorded-finalized'}))
    .sort((a,b)=>String(b.finalizedAt).localeCompare(String(a.finalizedAt))).slice(0,50);
  return{funding:{status:complete?'worker-verified-snapshots':'partial',scope:'last-finalized-worker-snapshots-of-registered-launches',
    collectedLamports:complete?String(paid):null,spentLamports:complete?String(spent):null,maxAgeSeconds:180},
    launches:rows,history,historyStatus:'worker-recorded-finalized',
    evidenceNote:'Budgets are timestamped finalized worker snapshots. History records verified execution receipts; page rendering does not re-execute or prove a new payment.'};
}
