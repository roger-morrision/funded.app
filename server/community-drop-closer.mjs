import {journalCommunityClose} from './community-close-journal.mjs';
import assert from 'node:assert/strict';import {verifiedStoredCommunityClose} from './community-close-proof.mjs';
export {decodeCommunityDrop,buildCloseCommunityDropTransaction} from './community-close-instruction.mjs';
// Devnet only. Every fresh close shares the normal protected payer reservation
// and immutable per-mint budget. Existing originals are receipt-only recovery.
export async function closeExpiredCommunityDrops({connection,ledger,store,programId,authority,
 expectedProgramDataSha256,cluster='devnet',programEvidence,now=()=>Math.floor(Date.now()/1000),logger=console,generation}){
 if(cluster!=='devnet')return[];const state=await ledger.read(),results=[];assert(store?.read&&store?.update,'Close requires a durable execution store.');const app=await store.read();
 assert(!Object.hasOwn(app,'communityExecutions')||app.communityExecutions&&typeof app.communityExecutions==='object'&&!Array.isArray(app.communityExecutions),'Close execution map is corrupt.');
 for(const record of Object.values(state.communityDrops||{})){
  if(!record?.openingSignature||record.programId!==programId||record.authority!==String(authority.publicKey)
   ||!Number.isSafeInteger(record.manifest?.expiresAt)||now()<record.manifest.expiresAt)continue;
  const row=app.communityExecutions?.[`community:${record.mint}:close`],budgetRequired=Object.hasOwn(app.communityExecutions?.__mint_budgets_v1||{},record.mint);
  if(verifiedStoredCommunityClose({row,record,programId,approvedHash:expectedProgramDataSha256,budgetRequired}))continue;
  const result=await journalCommunityClose({connection,ledger,store,record,programId,authority,approvedHash:expectedProgramDataSha256,programEvidence,now,generation});
  results.push({mint:record.mint,...result});logger.log(JSON.stringify({event:'community_drop_close_reconciled',mint:record.mint,status:result.status,signature:result.signature||null}));
 }
 return results;
}
