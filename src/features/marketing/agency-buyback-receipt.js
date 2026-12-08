import {AGENCY_RECEIPT_PROGRAM,AGENCY_RECEIPT_SCOPE} from '../../../config/agency-history.js';

export function agencyBuybackReceipt(data,mint,agentId){
 const agent={'buyback-100k':1,'buyback-300k':2}[agentId];
 if(!agent||data?.historyStatus!=='worker-recorded-finalized'||!Array.isArray(data.history))return null;
 const current=data.verification,recorded=data.historyVerification;
 const trusted=data.status==='deployment-verified'&&data.active===true
  &&current?.scope==='reviewed-devnet-program-and-fresh-worker'
  &&/^[1-9A-HJ-NP-Za-km-z]{32,44}$/.test(current.programId)
  &&/^[a-f0-9]{64}$/.test(current.approvedHash)&&/^[a-f0-9]{40}$/.test(current.build)
  ||recorded?.scope===AGENCY_RECEIPT_SCOPE
  &&recorded.programId===(import.meta.env?.VITE_FUNDED_FEE_ROUTER_PROGRAM_ID||AGENCY_RECEIPT_PROGRAM)
  &&/^[a-f0-9]{64}$/.test(recorded.approvedHash);
 if(!trusted)return null;
 return data.history.find(row=>row.mint===mint&&row.agent===agent&&row.status==='worker-recorded-finalized'
  &&row.ownCoinBurnVerified===true&&Number.isSafeInteger(row.slot)&&row.slot>0
  &&/^[1-9A-HJ-NP-Za-km-z]{64,88}$/.test(row.signature))||null;
}
