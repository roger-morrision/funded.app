import assert from 'node:assert/strict';import {ABORTED_BK_RUN,assertCleanupAuthorization} from './community-aborted-cleanup.mjs';import {validateCleanupState} from './community-cleanup-journal.mjs';
// This exception resumes only the retained aborted QA sale. It never changes
// its journal, forensic identities, original wire or original expense limits.
export const CLEANUP_UPGRADE_ORIGINAL=Object.freeze({localRevision:'248afd4c2ad2464e3d6af816c504c095df9a2a43',deployedRevision:'479d3d82ec2ac5a11a1aed3a0c3bbedf056409ef',
 mint:ABORTED_BK_RUN.mint,wallet:ABORTED_BK_RUN.wallet,funder:ABORTED_BK_RUN.funder,
 sellSignature:'KAZkwYkiZmqAYAXSFv8msPMpq6qL6Jq6wM54BPFocUnCu6byEFoCXVCbDYZAkpJ5VL9cMAxYAKfPWdADiYsB1pE',sellSlot:531034684,sellNativeCreditLamports:'301623219',sellQuoteId:'91ed49b4-579b-4c37-86d1-3300296fff86',sellAppFeeLamports:'3047114'});
const revision=value=>typeof value==='string'&&/^[a-f0-9]{40}$/.test(value),units=value=>{assert(typeof value==='string'&&/^(0|[1-9]\d*)$/.test(value));return BigInt(value);};
export function parseCleanupRuntimeUpgrade(flags=[],{action,localRevision,deployedRevision}){
 const remainingFlags=[],selected={};for(let i=0;i<flags.length;i++){
  const flag=flags[i];if(!['--runtime-revision','--current-deployment'].includes(flag)){remainingFlags.push(flag);continue;}
  assert(!Object.hasOwn(selected,flag),'Duplicate runtime upgrade option.');const value=flags[++i];assert(revision(value),'A full committed runtime/deployment revision is required.');selected[flag]=value;
 }
 const enabled=Object.keys(selected).length>0;
 if(enabled){assert(Object.hasOwn(selected,'--runtime-revision')&&Object.hasOwn(selected,'--current-deployment'),'Both runtime upgrade revision options are required.');assert(['reconcile','close-refund'].includes(action),'Runtime upgrade cannot authorize a new sell.');assert(!remainingFlags.includes('--archive-empty-state'),'Runtime upgrade cannot archive or replace the original journal.');assert.equal(localRevision,CLEANUP_UPGRADE_ORIGINAL.localRevision);assert.equal(deployedRevision,CLEANUP_UPGRADE_ORIGINAL.deployedRevision);}
 return{enabled,originalLocalRevision:localRevision,originalDeployedRevision:deployedRevision,runtimeRevision:selected['--runtime-revision']||localRevision,currentDeployment:selected['--current-deployment']||deployedRevision,remainingFlags};
}
export function assertCleanupRuntimeAuthorization({runtime,abortedRun,currentHead,env=process.env}){
 assert.equal(currentHead,runtime.runtimeRevision,'Cleanup runtime differs from the committed HEAD.');if(runtime.enabled)assert(abortedRun,'Runtime upgrades are limited to this explicit aborted QA cleanup.');
 assertCleanupAuthorization({abortedRun,localRevision:runtime.runtimeRevision,env});
 return{mode:runtime.enabled?'reviewed-runtime-upgrade':'original-runtime',runtimeRevision:runtime.runtimeRevision,currentDeployment:runtime.currentDeployment,originalLocalRevision:runtime.originalLocalRevision,originalDeployedRevision:runtime.originalDeployedRevision};
}
export function assertCleanupRuntimeDeployment({runtime,status,fees}){
 assert.equal(status?.build,runtime.currentDeployment,'The live API deployment differs from the requested runtime context.');
 if(runtime.enabled)assert(status.cluster==='devnet'&&status.status==='operational','Runtime upgrade requires the exact operational Devnet deployment.');
 assert(fees?.cluster==='devnet'&&fees.policy?.tradeBps===100&&fees.tradeReferrals?.enabled===true&&fees.tradeReferrals.ready===true,'The reviewed normal 100bps fee policy is unavailable.');
}
export function assertCleanupRuntimeUpgradeState({runtime,action,state,fees,complete=false}){
 if(!runtime.enabled)return;
 assert(['reconcile','close-refund'].includes(action),'Runtime upgrade cannot authorize a new sell.');validateCleanupState(state);
 for(const field of ['mint','wallet','funder','localRevision','deployedRevision'])assert.equal(state[field],CLEANUP_UPGRADE_ORIGINAL[field],'Original cleanup provenance changed.');
 assert(state.abortedCleanup===true&&state.airdropVerified===false);const sell=state.actions.sell;assert(sell?.label==='sell'&&sell.signature===CLEANUP_UPGRADE_ORIGINAL.sellSignature&&sell.attempted===true,'The reviewed original sale is required.');
 assert.equal(sell.quote?.id,CLEANUP_UPGRADE_ORIGINAL.sellQuoteId);assert.equal(sell.quote?.feeRaw,CLEANUP_UPGRADE_ORIGINAL.sellAppFeeLamports);assert.equal(sell.tokenAmountRaw,state.genuineRaw);
 if(action==='close-refund')assert(!Object.hasOwn(state.actions,'close-refund'),'An existing refund original must only be reconciled, never replaced.');
 for(const row of Object.values(state.actions))assert(row.attempted===true,'A signed but unsubmitted original needs operator reconciliation.');
 assert.equal(fees?.tradeRecipient,sell.quote.treasury,'The current trade recipient differs from the original sale policy.');assert.equal(fees.tradeReferrals?.treasury,sell.quote.treasury);assert.equal(fees.tradeReferrals.referralVault,sell.quote.referralVault);assert.deepEqual(fees.tradeReferrals.policy,sell.quote.policy,'The current referral recipient policy changed.');
 const rows=Object.values(state.actions);assert(units(state.originalSpentLamports)+rows.reduce((n,r)=>n+units(r.budgetChargeLamports),0n)<=398000000n,'The original398m expense envelope cannot be expanded.');assert(units(state.originalNetworkLamports)+rows.reduce((n,r)=>n+units(r.networkFeeCapLamports),0n)<=50000n,'The original50k fee envelope cannot be expanded.');
 if(!complete)return;
 for(const row of rows){assert(row.proof?.signature===row.signature&&row.proof.finalized===true&&Number.isSafeInteger(row.proof.slot)&&row.proof.slot>0,'Every existing original needs its full proof before private key access.');assert(units(row.proof.networkFeeLamports)<=units(row.networkFeeCapLamports));}
 const proof=sell.proof;assert.equal(proof.slot,CLEANUP_UPGRADE_ORIGINAL.sellSlot);assert.equal(proof.netCreditLamports,CLEANUP_UPGRADE_ORIGINAL.sellNativeCreditLamports);assert.equal(proof.tokenDebitRaw,state.genuineRaw);assert.equal(proof.appFeeLamports,CLEANUP_UPGRADE_ORIGINAL.sellAppFeeLamports);
}
