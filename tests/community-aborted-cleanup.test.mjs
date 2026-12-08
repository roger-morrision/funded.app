import test from 'node:test';import assert from 'node:assert/strict';import {readFile,mkdtemp,writeFile,realpath,rm} from 'node:fs/promises';import {createHash} from 'node:crypto';import {tmpdir} from 'node:os';import {join,dirname,basename} from 'node:path';
import {PublicKey,Transaction,VersionedTransaction} from '@solana/web3.js';
import {ABORTED_BK_RUN,assertCleanupAuthorization,verifyAbortedCleanupEvidence,loadCleanupEligibility} from '../scripts/devnet-e2e/community-aborted-cleanup.mjs';
import {encodeAgencyRules} from '../agency-rules-v3.js';import {agencyDiscriminator} from '../agency-mint-router-v3.js';
async function fixture(){
 const data=JSON.parse(await readFile(new URL('./fixtures/community-aborted-public-receipts.json',import.meta.url),'utf8')),original=data.original;
 const originalStateHash=createHash('sha256').update(JSON.stringify(original)).digest('hex'),currentRevision='a'.repeat(40);
 const forensic={status:'raw-archive-unavailable',airdropVerified:false,rawArchiveAvailable:false,cluster:'devnet',...ABORTED_BK_RUN,originalRevision:original.revision,currentDeployedRevision:currentRevision,originalStateSha256:originalStateHash};
 const receipts=new Map(data.rows.map(row=>{const tx=structuredClone(row.receipt),wire=Buffer.from(row.transactionBase64,'base64');try{tx.transaction.message=Transaction.from(wire).compileMessage();}catch{tx.transaction.message=VersionedTransaction.deserialize(wire).message;}
  if(tx.meta.loadedAddresses)for(const kind of ['writable','readonly'])tx.meta.loadedAddresses[kind]=tx.meta.loadedAddresses[kind].map(key=>new PublicKey(key));return [row.signature,{tx,status:row.status}];}));
 const policy=Buffer.alloc(663);agencyDiscriminator('MintAgencyPolicyV3').copy(policy);new PublicKey(ABORTED_BK_RUN.mint).toBuffer().copy(policy,8);
 encodeAgencyRules({marketCapUsd:[1,2],communityWindowSeconds:300,promotionIntervalSeconds:300}).copy(policy,623);
 const connection={getGenesisHash:async()=> 'EtWTRABZaYq6iMfeYKouRu166VU2xqa1wcaWoxPkrZBG',getTransaction:async signature=>receipts.get(signature)?.tx,
  getSignatureStatuses:async signatures=>({value:signatures.map(signature=>receipts.get(signature)?.status)}),getAccountInfo:async()=>({owner:new PublicKey(ABORTED_BK_RUN.programId),executable:false,data:policy}),
  getSlot:async()=>530830000,getBlockTime:async()=>ABORTED_BK_RUN.expiresAt+1};
 return {original,originalStateHash,currentRevision,forensic,connection,receipts,policy,readProgramProof:async()=>({account:{executable:true},sha256:ABORTED_BK_RUN.programDataSha256})};
}
test('aborted cleanup has a distinct explicit revision-pinned GO and cannot inherit positive authorization',()=>{
 const revision='a'.repeat(40);assert.throws(()=>assertCleanupAuthorization({abortedRun:true,localRevision:revision,env:{QA_COMMUNITY_CLEANUP_APPROVED:revision}}));
 assert.throws(()=>assertCleanupAuthorization({abortedRun:false,localRevision:revision,env:{QA_COMMUNITY_ABORTED_CLEANUP_APPROVED:revision}}));
 assert.doesNotThrow(()=>assertCleanupAuthorization({abortedRun:true,localRevision:revision,env:{QA_COMMUNITY_ABORTED_CLEANUP_APPROVED:revision}}));
 assert.throws(()=>assertCleanupAuthorization({abortedRun:true,localRevision:revision,env:{QA_COMMUNITY_ABORTED_CLEANUP_APPROVED:'b'.repeat(40)}}));
});
test('the genuine expired original run can be returned while remaining explicitly unverified',async()=>{
 const f=await fixture(),result=await verifyAbortedCleanupEvidence(f);assert.equal(result.airdropVerified,false);assert.equal(result.status,'raw-archive-unavailable');assert.equal(result.expiredAt,ABORTED_BK_RUN.expiresAt);
});
test('changed wallet, funder, original receipt, slot, current program hash or window cannot enter aborted cleanup',async()=>{
 for(const mutate of [f=>{f.forensic.status='passed';},f=>{f.forensic.airdropVerified=true;},f=>{f.forensic.rawArchiveAvailable=true;},
  f=>{f.forensic.wallet=ABORTED_BK_RUN.funder;},f=>{f.forensic.funder=ABORTED_BK_RUN.wallet;},f=>{f.forensic.buySignature=ABORTED_BK_RUN.migrationSignature;},
  f=>{f.forensic.migrationSlot++;},f=>{f.forensic.expiresAt++;},f=>{f.forensic.originalStateSha256='f'.repeat(64);},
  f=>{f.readProgramProof=async()=>({account:{executable:true},sha256:'f'.repeat(64)});},f=>{f.policy.writeBigInt64LE(301n,647);},
  f=>{f.connection.getBlockTime=async()=>ABORTED_BK_RUN.expiresAt-1;},f=>{f.receipts.get(ABORTED_BK_RUN.buySignature).status.slot++;},
  f=>{f.receipts.get(ABORTED_BK_RUN.migrationSignature).tx.transaction.signatures=['wrong'];},f=>{f.connection.getGenesisHash=async()=> 'mainnet';},
  f=>{f.original.wires=[];},f=>{const tx=f.receipts.get(ABORTED_BK_RUN.fundingSignature).tx,index=tx.transaction.message.accountKeys.findIndex(k=>String(k)===ABORTED_BK_RUN.wallet);tx.meta.postBalances[index]++;},
  f=>{f.receipts.get(ABORTED_BK_RUN.migrationSignature).tx.meta.fee=2**53;}]){
  const f=await fixture();mutate(f);await assert.rejects(verifyAbortedCleanupEvidence(f));
 }
});
test('the normal positive loader rejects the honest aborted bundle instead of treating forensic receipts as an airdrop proof',async()=>{
 const f=await fixture(),directory=await mkdtemp(join(tmpdir(),'funded-aborted-loader-'));
 try{const bundleFile=join(directory,'forensic.json');await writeFile(bundleFile,JSON.stringify(f.forensic));await writeFile(join(directory,'state.json'),JSON.stringify(f.original));
  await assert.rejects(loadCleanupEligibility({connection:{},bundleFile,directory,deployedRevision:f.currentRevision,abortedRun:false}));
 }finally{const actual=await realpath(directory);assert.equal(dirname(actual),await realpath(tmpdir()));assert(basename(actual).startsWith('funded-aborted-loader-'));await rm(actual,{recursive:true,force:true});}
});
