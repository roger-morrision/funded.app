import test from 'node:test';
import assert from 'node:assert/strict';
import {createHash} from 'node:crypto';
import {Keypair,Transaction} from '@solana/web3.js';
import bs58 from 'bs58';
import {allocationAuditHash as hash} from '../server/allocation-audit-hash.mjs';
import {createXWalletPrefundingRenewal} from '../server/x-wallet-prefund-renewal.mjs';
import {renewalFixture} from './fixtures/x-wallet-renewal.mjs';

const digest=bytes=>createHash('sha256').update(bytes).digest('hex');
async function followupFixture(){
 const f=renewalFixture(),first=await f.run(createXWalletPrefundingRenewal(f.admission)),signed=f.approve(first);
 await f.store.update(state=>{for(const row of Object.values(state.v3CreatorRewardFunding))Object.assign(row.xWalletPreFunding.attempts.funding,{state:'wallet-approved',walletSignedTransaction:signed.walletSignedTransaction});});
 const state=await f.store.read(),record=f.getRecord(state),old=record.attempts.funding,tx=Transaction.from(Buffer.from(old.walletSignedTransaction,'base64'));
 const admission={...f.admission,admissionId:'owner-bk-poll-recovery-20261212',priorWalletApprovalId:old.walletApprovalId,priorWalletSignature:bs58.encode(tx.signature),
  priorMessageHash:digest(tx.serializeMessage()),priorActualBlockhash:tx.recentBlockhash,priorWalletWireSha256:digest(Buffer.from(old.walletSignedTransaction,'base64')),
  priorAttemptHash:hash(old),priorRequestHash:hash(old.request),priorEnvelopeHash:hash(record),
  memberRecordHashes:f.context.intent.sources.map(({source})=>({source,hash:hash(state.v3CreatorRewardFunding[source])})),
  priorRenewalLineage:{admissionId:record.approvalRenewalUse.admissionId,archiveLength:1,useHash:hash(record.approvalRenewalUse),archiveHash:hash(record.approvalRenewalArchive)}};
 const isValid=f.connection.isBlockhashValid;
 f.connection.isBlockhashValid=async(blockhash,...rest)=>blockhash===tx.recentBlockhash?{context:{slot:600},value:false}:isValid(blockhash,...rest);
 f.connection.getLatestBlockhash=async()=>{f.latest++;return{blockhash:String(Keypair.fromSeed(new Uint8Array(32).fill(92)).publicKey),lastValidBlockHeight:1000};};
 return{f,admission,record,signed};
}

test('an exact followup archives both expired approvals and admits only one fresh unsigned request through restart and completion',async()=>{
 const {f,admission,record,signed}=await followupFixture(),renew=createXWalletPrefundingRenewal(admission);
 const outcomes=await Promise.all([f.run(renew),f.run(renew)]);
 assert(outcomes.every(r=>r.status===202));assert.equal(outcomes[0].data.walletApprovalId,outcomes[1].data.walletApprovalId);
 const saved=f.getRecord(await f.store.read());assert.equal(saved.approvalRenewalArchive.length,2);
 assert.equal(hash(saved.approvalRenewalArchive.slice(0,1)),hash(record.approvalRenewalArchive));
 assert.equal(hash(saved.approvalRenewalArchive[1].original),admission.priorAttemptHash);assert.equal(f.signs+f.sends,0);
 const replay=await f.run(renew,signed);assert.notEqual(replay.status,200);assert.equal(f.signs+f.sends,0);
 for(const walletApprovalId of [record.approvalRenewalArchive[0].original.walletApprovalId,saved.approvalRenewalUse.walletApprovalId]){
  const firstReplay=await f.run(renew,{walletApprovalId,walletSignedTransaction:record.approvalRenewalArchive[0].original.walletSignedTransaction});
  assert.notEqual(firstReplay.status,200);assert.equal(f.signs+f.sends,0);
 }
 const restarted=await f.run(createXWalletPrefundingRenewal(admission));assert.equal(restarted.data.walletApprovalId,saved.approvalRenewalUse.walletApprovalId);
 const completed=await f.run(renew,f.approve(restarted));assert.equal(completed.status,200);assert.equal(f.signs,1);assert.equal(f.sends,1);
 assert.equal((await f.run(renew)).status,200);assert.equal(f.signs,1);assert.equal(f.sends,1);
});

test('an expired second renewed approval retains both archives and cannot consume a third renewal',async()=>{
 const {f,admission}=await followupFixture(),renew=createXWalletPrefundingRenewal(admission),draft=await f.run(renew),signed=f.approve(draft);
 const tx=Transaction.from(Buffer.from(signed.walletSignedTransaction,'base64'));
 await f.store.update(state=>{for(const row of Object.values(state.v3CreatorRewardFunding))Object.assign(row.xWalletPreFunding.attempts.funding,{state:'wallet-approved',walletSignedTransaction:signed.walletSignedTransaction});});
 const isValid=f.connection.isBlockhashValid;f.connection.isBlockhashValid=async(blockhash,...rest)=>blockhash===tx.recentBlockhash?{context:{slot:600},value:false}:isValid(blockhash,...rest);
 const before=hash(await f.store.read()),result=await f.run(createXWalletPrefundingRenewal(admission));
 assert.notEqual(result.data.status,'awaiting-wallet-signature');assert.notEqual(result.status,200);assert.equal(hash(await f.store.read()),before);
 assert.equal(f.getRecord(await f.store.read()).approvalRenewalArchive.length,2);assert.equal(f.signs+f.sends,0);
});

test('a followup refuses changed predecessor archive, admission use, source or signing marker without renewal or authority signing',async()=>{
 for(const change of ['archive','use','source','signing']){
  const {f,admission}=await followupFixture();
  await f.store.update(state=>{for(const row of Object.values(state.v3CreatorRewardFunding)){
   if(change==='archive')row.xWalletPreFunding.approvalRenewalArchive[0].originalHash='f'.repeat(64);
   if(change==='use')row.xWalletPreFunding.approvalRenewalUse.requestHash='f'.repeat(64);
   if(change==='source')row.amount='1';
   if(change==='signing')row.xWalletPreFunding.attempts.funding.signingToken='retained-original';
  }});
  const before=hash(await f.store.read()),result=await f.run(createXWalletPrefundingRenewal(admission));
  assert.notEqual(result.status,200);assert.notEqual(result.data.status,'awaiting-wallet-signature');assert.equal(f.signs+f.sends,0);assert.equal(hash(await f.store.read()),before);
 }
});
