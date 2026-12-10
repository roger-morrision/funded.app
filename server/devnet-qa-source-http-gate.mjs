import{qaSourceRequestV4,rememberQaSourceRequestV4}from'./devnet-qa-source-request-v4.mjs';
import{resolveQaSourceAdmission}from'./devnet-qa-source-admission.mjs';
import{requireQaProbeRequest}from'./devnet-qa-source-physical-v4.mjs';
import assert from'node:assert/strict';
import{qaSourceDigest}from'./devnet-qa-source-fence.mjs';
const requests={get:qaSourceRequestV4,has:req=>!!qaSourceRequestV4(req),set:rememberQaSourceRequestV4},responses=new WeakMap();
export async function enterQaSourceRequest({req,admission,mint,kind,sourceSignature=null,findOriginal=()=>null}){
 if(!admission||mint!==admission.mint)return null;
 admission=resolveQaSourceAdmission(admission,{mode:'retention'});
 const old=requests.get(req);if(old){assert(old.admission===admission&&old.mint===mint&&old.kind===kind&&old.sourceSignature===sourceSignature);return old.ticket;}
 const result=await admission.update(state=>{const original=findOriginal(state);if(original?.signature)return{original:structuredClone(original),ticket:null};if(kind==='buyback')requireQaProbeRequest(req);return{ticket:admission.admit(state,{req,mint,kind,sourceSignature})};});
 requests.set(req,{admission,mint,kind,sourceSignature,...result,reconcileOnly:!!result.original});return result.ticket;
}
export function rememberQaSourceRequest(req,{admission,mint,kind,ticket,sourceSignature=null}){assert(!requests.has(req));admission=resolveQaSourceAdmission(admission,{mode:'retention'});requests.set(req,{admission,mint,kind,ticket,sourceSignature,reconcileOnly:false});}
export const qaSourceReconcileOnly=req=>requests.get(req)?.reconcileOnly===true;
export const qaSourceOriginalFor=req=>structuredClone(requests.get(req)?.original);
export const qaSourceTicketFor=req=>requests.get(req)?.ticket||null;
export async function qaSourceBeforeSign(req,{transaction,role}={}){const entry=requests.get(req);if(!entry)return null;assert(!entry.reconcileOnly&&entry.ticket,'Existing original may reconcile only; no signer/replacement/quote.');if(entry.kind==='buyback'){requireQaProbeRequest(req);return null;}assert(transaction,'Actual source message required.');const bytes=transaction.message?.serialize?transaction.message.serialize():transaction.serializeMessage(),payer=String(transaction.message?.staticAccountKeys?.[0]||transaction.feePayer);return entry.admission.beforeSign(entry.ticket,{messageHash:qaSourceDigest(Buffer.from(bytes)),payer,role});}
export async function qaSourceBeforeSend(req){if(!requests.get(req))return null;throw Error('Selected source admission must run at its actual physical transport boundary.');}
export function qaSourceBindOriginal(req,state,original){const entry=requests.get(req);if(!entry)return;assert(!entry.reconcileOnly&&entry.ticket);return entry.admission.bind(state,entry.ticket,original);}
export function qaSourceFinishOriginal(req,state,original){const entry=requests.get(req);if(!entry||entry.reconcileOnly)return;return entry.admission.finish(state,entry.ticket,original);}
export function finalizeQaSourceSignature(state,{admission,mint,signature}){if(!admission||mint!==admission.mint)return;const tickets=Object.values(state.communityExecutions?.__devnet_qa_source_fences_v1?.tickets||{}).filter(t=>t.mint===mint&&t.original?.signature===signature);assert(tickets.length<=1,'Ambiguous original admissions require operator reconciliation.');if(tickets[0])return admission.finish(state,tickets[0],tickets[0].original);}
export function qaSourceFinalSubmitGuard(){throw Error('Selected source requires its actual final physical boundary; the legacy hook is unsupported.');}
export async function finalizeQaSourceCommitted(req,signature){const entry=requests.get(req);if(!entry)return;await entry.admission.update(state=>{const row=Object.values(state.v3BuybackOrders||{}).find(r=>r.signature===signature&&r.mint===entry.mint&&r.collectionSignature===entry.sourceSignature);assert(row?.status==='finalized'&&row.finalized===true&&row.burnInstructionVerified===true&&row.vaultDebitVerified===true,'Actual finalized original proof is required before ticket completion.');finalizeQaSourceSignature(state,{admission:entry.admission,mint:entry.mint,signature});});}
export function captureQaSourceResponse(req,status,data){if(requests.has(req))responses.set(req,{status,data:structuredClone(data)});}
export async function finishQaSourceResponse(req){const entry=requests.get(req),response=responses.get(req);if(!entry?.ticket||!response)return;await entry.admission.update(state=>{const t=state.communityExecutions?.__devnet_qa_source_fences_v1?.tickets?.[entry.ticket.operationId];assert(t);t.requestClosedAt=Date.now();t.httpStatus=response.status;
 // This records an observed response, not a finalized receipt. Acquisition
 // independently re-proves the exact signature and every source/journal row.
 if(!t.caseId&&/^[1-9A-HJ-NP-Za-km-z]{64,88}$/.test(response.data?.signature||response.data?.settlementSignature||''))t.responseSignature=response.data.signature||response.data.settlementSignature;
 // Never make an HTTP success a terminal financial ticket. Cross-store and
 // multi-wire actors require their own maintained original lifecycle proof.
 });}
