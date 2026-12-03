import assert from 'node:assert/strict';
import {createHash} from 'node:crypto';
import {PublicKey,VersionedTransaction} from '@solana/web3.js';
import {getAssociatedTokenAddressSync,TOKEN_2022_PROGRAM_ID} from '@solana/spl-token';
import bs58 from 'bs58';import nacl from 'tweetnacl';
import {buildRewardManifest} from '../reward-merkle.js';
import {rewardAddresses,rewardReserveAddress} from './automatic-reward-chain.mjs';
import {communityAddresses} from './community-claim-chain.mjs';
import {parseCycleFields,parseReserve,parsePayment} from './reward-account-codec.mjs';
import {rewardPayoutProof} from './reward-payout-evidence.mjs';
import {verifyCompensationReceipt} from './community-compensation.mjs';
export const CYCLE_APPROVAL=Object.freeze({hash:'7e70b83012a627531bb03841353ac5f360f0c280ef67158e14d512ad4b641107',
 previewHash:'7ca6fae3d4418d4966eac704bb2be90eeb49acb320ae2f15d66fdae8272b6afc',cutoffAt:1796186638,payoutAt:1796186639,cap:'120000000',allocations:78,
 owner:'7epA9KQ5wkwo5wZ5kcY8CfVUvpwVJoAMz2RNqt2ZwK5Y',program:'9E7wuzUbNLpauYH5BR6qPmg6mjb5qsZJW96zjLJELfCf',
 programHash:'8620382101dbb144a0cc5f3af1ce5c7f861f3766b8a75a127010b6444c3c9fc0',journalDir:'/app/data/devnet-community-compensation'});
export const cycleDigest=value=>createHash('sha256').update(value).digest('hex');
export const cycleUnits=value=>{assert(/^(0|[1-9]\d*)$/.test(String(value)));return BigInt(value);};
const pub=value=>new PublicKey(value),disc=name=>createHash('sha256').update('account:'+name).digest().subarray(0,8);
export function validateCycleCompensationPlan(plan){
 assert.equal(cycleDigest(JSON.stringify(plan)),CYCLE_APPROVAL.previewHash,'Reviewed unsigned preview changed');
 assert.equal(plan.approvalPlanHash,CYCLE_APPROVAL.hash);assert.equal(cycleDigest(JSON.stringify(plan.approvalIdentity)),CYCLE_APPROVAL.hash);
 assert.equal(plan.cluster,'devnet');assert.equal(plan.programId,CYCLE_APPROVAL.program);assert.equal(plan.programDataSha256,CYCLE_APPROVAL.programHash);assert.equal(plan.authority,CYCLE_APPROVAL.owner);
 assert.equal(plan.approvalIdentity.costLimitLamports,CYCLE_APPROVAL.cap);assert.equal(plan.allocations,78);assert.equal(plan.cycles.length,3);
 const phases=[],ids=new Set();
 for(const c of plan.cycles){
  const {vault,cycle}=rewardAddresses({programId:plan.programId,authority:plan.authority,mint:c.mint,cycleId:c.manifest.cycleId});
  assert.equal(c.cycle,String(cycle));assert.equal(c.reserve,String(rewardReserveAddress({programId:plan.programId,vault,asset:c.mint})));
  assert.equal(c.source,String(getAssociatedTokenAddressSync(pub(c.mint),vault,true,TOKEN_2022_PROGRAM_ID)));assert.equal(c.tokenProgram,String(TOKEN_2022_PROGRAM_ID));assert.equal(c.decimals,6);
  assert.deepEqual(buildRewardManifest({cycleId:c.manifest.cycleId,asset:c.mint,allocations:c.manifest.leaves}),c.manifest);
  const originalDrop=communityAddresses({programId:plan.programId,authority:plan.authority,mint:c.mint}).drop;
  const add=(kind,p,template)=>{const id=cycleDigest(CYCLE_APPROVAL.hash+':'+c.mint+':'+(p?.originalAllocationId||'setup'));
   const bytes=Buffer.from(template,'base64');assert.equal(bytes.toString('base64'),template);assert(bytes.length<=1232);
   const tx=VersionedTransaction.deserialize(bytes);assert.equal(tx.signatures.length,1);assert(tx.signatures[0].every(x=>x===0),'Template was already signed');
   assert.equal(String(tx.message.getAccountKeys().get(0)),plan.authority);assert.equal(tx.message.header.numRequiredSignatures,1);
   assert.equal(cycleDigest(tx.message.serialize()),p?.messageHash||c.setup.messageHash);assert(!ids.has(id));ids.add(id);
   phases.push({id,kind,cycle:c,payout:p,template,vault:String(vault),originalDrop:String(originalDrop)});};
  add('setup',null,c.setup.unsignedTransactionBase64);
  for(const p of c.payouts){const leaf=c.manifest.leaves[p.index];assert.equal(leaf.recipient,p.recipient);assert.equal(leaf.amount,p.amountBaseUnits);
   assert.equal(p.destination,String(getAssociatedTokenAddressSync(pub(c.mint),pub(p.recipient),true,TOKEN_2022_PROGRAM_ID)));
   assert.equal(p.payment,String(rewardAddresses({programId:plan.programId,authority:plan.authority,mint:c.mint,cycleId:c.manifest.cycleId,recipient:p.recipient}).payment));
   const originalPayment=communityAddresses({programId:plan.programId,authority:plan.authority,mint:c.mint,recipient:p.recipient}).payment;
   const originalId=cycleDigest(JSON.stringify(['funded-community-recovery-v1',plan.programId,c.mint,String(originalDrop),c.originalRoot,c.originalSnapshotHash,p.originalIndex,p.recipient,p.amountBaseUnits]));assert.equal(originalId,p.originalAllocationId);
   add('payout',{...p,originalPayment:String(originalPayment)},p.unsignedTransactionBase64);
  }
 }
 assert.equal(phases.length,81);assert.equal(phases.filter(p=>p.kind==='payout').length,78);return phases;
}
export function freshCycleTransaction(phase,blockhash){
 const tx=VersionedTransaction.deserialize(Buffer.from(phase.template,'base64'));assert(tx.signatures.every(s=>s.every(x=>x===0)));tx.message.recentBlockhash=String(pub(blockhash));return tx;
}
export function requireSavedCycleWire({phase,row,owner=CYCLE_APPROVAL.owner}){
 assert.equal(row.phaseId,phase.id);const raw=Buffer.from(row.wire,'base64');assert.equal(raw.toString('base64'),row.wire);assert(raw.length<=1232);
 const tx=VersionedTransaction.deserialize(raw),expected=freshCycleTransaction(phase,tx.message.recentBlockhash);if(row.blockhash!==undefined)assert.equal(row.blockhash,tx.message.recentBlockhash,'Saved blockhash differs from signed wire');
 assert(Buffer.from(tx.message.serialize()).equals(Buffer.from(expected.message.serialize())),'Saved phase differs from reviewed template');
 assert.equal(tx.signatures.length,1);assert.equal(String(tx.message.getAccountKeys().get(0)),String(owner));
 assert(nacl.sign.detached.verify(tx.message.serialize(),tx.signatures[0],pub(owner).toBytes()),'Invalid saved phase signature');assert.equal(bs58.encode(tx.signatures[0]),row.signature);return row;
}
export function verifyCurrentCycle(c,accounts,paidAmount,{allowAbsent=false}={}){
 const owned=info=>info?.owner?.equals(pub(CYCLE_APPROVAL.program))&&!info.executable;
 const vault=rewardAddresses({programId:CYCLE_APPROVAL.program,authority:CYCLE_APPROVAL.owner,mint:c.mint}).vault,vi=accounts.get(String(vault));
 assert(owned(vi)&&vi.data.length===73&&vi.data.subarray(0,8).equals(disc('RewardVault')));assert(pub(vi.data.subarray(8,40)).equals(pub(CYCLE_APPROVAL.owner))&&pub(vi.data.subarray(40,72)).equals(pub(c.mint)));
 const ri=accounts.get(c.reserve),ci=accounts.get(c.cycle);
 if(!ri&&!ci){assert(allowAbsent&&cycleUnits(paidAmount)===0n,'Committed setup disappeared');return null;}
 assert(owned(ri)&&owned(ci));const reserve=parseReserve(ri),cycle=parseCycleFields(ci);assert(reserve&&cycle&&ci.data.length===174);
 assert.equal(reserve.vault,String(vault));assert.equal(reserve.asset,c.mint);assert.equal(cycle.vault,String(vault));assert.equal(cycle.cycleId,c.manifest.cycleId);assert.equal(cycle.root,c.manifest.root);assert.equal(cycle.asset,c.mint);assert.equal(cycle.totalAmount,c.manifest.totalAmount);assert.equal(cycle.leafCount,c.manifest.leaves.length);assert.equal(cycle.reserved,true);
 assert.equal(cycle.cutoffAt,CYCLE_APPROVAL.cutoffAt);assert.equal(cycle.payoutAt,CYCLE_APPROVAL.payoutAt);
 const vaultBump=PublicKey.findProgramAddressSync([Buffer.from('reward-vault-v1'),pub(CYCLE_APPROVAL.owner).toBuffer(),pub(c.mint).toBuffer()],pub(CYCLE_APPROVAL.program))[1],reserveBump=PublicKey.findProgramAddressSync([Buffer.from('reward-reserve-v1'),vault.toBuffer(),pub(c.mint).toBuffer()],pub(CYCLE_APPROVAL.program))[1],cycleBump=PublicKey.findProgramAddressSync([Buffer.from('reward-cycle-v1'),vault.toBuffer(),Buffer.from(c.manifest.cycleId,'hex')],pub(CYCLE_APPROVAL.program))[1];
 assert.equal(vi.data[72],vaultBump);assert.equal(reserve.bump,reserveBump);assert.equal(ci.data[172],cycleBump);
 assert.equal(cycleUnits(cycle.distributedAmount),cycleUnits(paidAmount));assert.equal(cycleUnits(reserve.outstanding),cycleUnits(c.manifest.totalAmount)-cycleUnits(paidAmount));return{cycle,reserve};
}
// Solana may omit token metadata for an unchanged readonly account. The exact
// approved setup message cannot escalate that account to writable in a CPI.
export function verifyReadOnlySetupSource({message,meta,source,mint,owner}){
 const keys=message.getAccountKeys(),indices=Array.from({length:keys.length},(_,i)=>i).filter(i=>String(keys.get(i))===String(source));
 assert.equal(indices.length,1);const index=indices[0];assert.equal(message.isAccountWritable(index),false,'Setup source must remain readonly');
 const rows=name=>{const value=meta[name]??[];assert(Array.isArray(value),'Malformed setup token metadata');const matches=value.filter(r=>r.accountIndex===index);assert(matches.length<=1,'Repeated setup token balance');return matches[0];};
 const before=rows('preTokenBalances'),after=rows('postTokenBalances');if(!before&&!after)return;
 assert(before&&after,'One-sided setup token metadata');
 for(const row of [before,after]){assert.equal(row.mint,String(mint));assert.equal(row.owner,String(owner));assert(typeof row.uiTokenAmount?.amount==='string'&&/^(0|[1-9]\d*)$/.test(row.uiTokenAmount.amount));assert(cycleUnits(row.uiTokenAmount.amount)<=0xffffffffffffffffn);}
 assert.equal(before.uiTokenAmount.amount,after.uiTokenAmount.amount,'Readonly setup source token balance changed');
}
export function verifyCyclePhaseReceipt({phase,row,receipt,decimals=6}){
 requireSavedCycleWire({phase,row});const tx=VersionedTransaction.deserialize(Buffer.from(row.wire,'base64'));
 assert.equal(receipt?.transaction?.signatures?.[0],row.signature);assert(Buffer.from(receipt.transaction.message.serialize()).equals(Buffer.from(tx.message.serialize())));assert.equal(receipt.meta?.err,null);assert(Number.isSafeInteger(receipt.slot)&&receipt.slot>0);
 const pre=receipt.meta.preBalances,post=receipt.meta.postBalances;assert(Array.isArray(pre)&&Array.isArray(post)&&pre.length===post.length&&pre.every(Number.isSafeInteger)&&post.every(Number.isSafeInteger));assert(Number.isSafeInteger(receipt.meta.fee)&&receipt.meta.fee>=0);
 assert(pre.every(x=>x>=0)&&post.every(x=>x>=0));const cost=BigInt(pre[0])-BigInt(post[0]);assert(cost>=BigInt(receipt.meta.fee));assert.equal(pre.reduce((s,n,i)=>s+BigInt(n)-BigInt(post[i]),0n),BigInt(receipt.meta.fee));
 const keys=tx.message.getAccountKeys(),at=address=>{for(let i=0;i<keys.length;i++)if(String(keys.get(i))===String(address))return i;throw Error('Missing phase account');};
 const c=phase.cycle;
 if(phase.kind==='setup'){
  const allowed=new Set([0,at(c.reserve),at(c.cycle)]);for(const address of [c.reserve,c.cycle]){const i=at(address);assert.equal(pre[i],0);assert(post[i]>0);}
  assert(pre.every((n,i)=>allowed.has(i)||n===post[i]));
  verifyReadOnlySetupSource({message:tx.message,meta:receipt.meta,source:c.source,mint:c.mint,owner:phase.vault});
  return{signature:row.signature,slot:receipt.slot,costLamports:String(cost),balanceDeltaVerified:true,payments:[]};
 }
 const p=phase.payout,leaf=c.manifest.leaves[p.index];const proof=rewardPayoutProof(receipt,{program:pub(CYCLE_APPROVAL.program),cycle:pub(c.cycle),vault:pub(phase.vault),manifest:c.manifest,leaf,bitmap:false});assert(proof&&proof.signature===row.signature);
 const batch={mint:c.mint,sourceTokenAccount:c.source,recipients:[{id:p.originalAllocationId,mint:c.mint,recipient:p.recipient,destinationTokenAccount:p.destination,amountBaseUnits:p.amountBaseUnits}]};
 const result=verifyCompensationReceipt({receipt,wire:row.wire,batch,owner:CYCLE_APPROVAL.owner,sourceTokenOwner:phase.vault,decimals});
 const allowed=new Set([0,at(p.payment),at(p.destination)]);assert.equal(pre[at(p.payment)],0);assert(post[at(p.payment)]>0);assert(pre.every((n,i)=>allowed.has(i)||n===post[i]));return{...result,rewardProofVerified:true};
}
export function verifyCyclePayment(phase,info){const p=phase.payout;assert(info?.owner.equals(pub(CYCLE_APPROVAL.program))&&!info.executable&&info.data.length===100);const record=parsePayment(info);assert(record&&record.cycle===phase.cycle.cycle&&record.recipient===p.recipient&&record.amount===p.amountBaseUnits&&record.receivedAmount===p.amountBaseUnits&&record.leafIndex===p.index);return record;}
