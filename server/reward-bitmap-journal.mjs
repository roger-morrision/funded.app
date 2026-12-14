import assert from 'node:assert/strict';
import {createGenerationRewardBoundary,generationScopedRewardStore,capturedGenerationRewardStore,requireGenerationRewardOriginal} from './devnet-generation-reward-boundary.mjs';
import {Transaction} from '@solana/web3.js';
import {randomUUID} from 'node:crypto';
import {TOKEN_2022_PROGRAM_ID,unpackMint,getAccountLen,getExtensionTypes,getAccountTypeOfMintType,ExtensionType} from '@solana/spl-token';
import {SOLANA_GENESIS} from '../solana-network.js';
import {readCommittedRewardContext} from './reward-committed-context.mjs';
import {expiryDigest,expiryObjectHash} from './reward-expiry-attempt.mjs';
import{assertQaRewardFileNativeSupported}from'./devnet-qa-reward-file-native-policy-v4.mjs';
import {bitmapIntentHash,bitmapAccountSnapshot,requireBitmapPayoutAttempt} from './reward-bitmap-attempt.mjs';
import {finalizedBitmapPayoutAttempt} from './reward-bitmap-proof.mjs';
import {bitmapPaid} from './reward-rent.mjs';
import {completedRewardPayment} from './reward-paid-record.mjs';
const plain=value=>value!==null&&typeof value==='object'&&!Array.isArray(value)&&Object.getPrototypeOf(value)===Object.prototype;
const map=(row,name)=>{if(!Object.hasOwn(row,name))return{};assert(plain(row[name]),`Corrupt bitmap ${name} container.`);return row[name];};
export async function submitBitmapLeaf(submit,plan,leaf,options){
 const [outcome]=await submit(plan,[leaf],options);if(outcome.error)throw outcome.error;return outcome.result;
}
export function createBitmapBatchSubmitter({committedContext,rawSubmitLeaves,...input}){
 return async(plan,leaves,{store,recoveryOnly=false,generationPermit,generationOriginal}={})=>{
  const boundary=createGenerationRewardBoundary({generation:input.generation,applicationStore:input.applicationStore,rewardStore:input.generationRewardStore||capturedGenerationRewardStore(store)});
  const sourceScope=await boundary.acquire(plan,'payout',{generationPermit,intentId:`bitmap:${plan.id}`,intentHash:bitmapIntentHash(plan,leaves)});
  const context=await committedContext(plan);
  if(context.record.receiptMode!=='bitmap'){
   if(boundary.selected())requireGenerationRewardOriginal(generationOriginal);
   return rawSubmitLeaves(plan,leaves,{generationPermit:sourceScope});
  }
  return executeBitmapPayoutBatch({...input,store,plan,leaves,recoveryOnly,generationPermit:sourceScope,generationOriginal,
   submit:(beforeBroadcast,beforePrepareTransaction)=>rawSubmitLeaves(plan,leaves,{beforeBroadcast,beforePrepareTransaction})});
 };
}
export async function executeBitmapPayoutBatch({store,plan,leaves,submit,recoveryOnly=false,...input}){
 const archiveStore=capturedGenerationRewardStore(store),boundary=createGenerationRewardBoundary({generation:input.generation,applicationStore:input.applicationStore,rewardStore:input.generationRewardStore||archiveStore});
 const sourceScope=await boundary.acquire(plan,'payout',{generationPermit:input.generationPermit,intentId:`bitmap:${plan.id}`,intentHash:bitmapIntentHash(plan,leaves)});
 store=generationScopedRewardStore(store,boundary,sourceScope);
 assert(store?.read&&store?.transaction&&typeof plan.id==='string'&&plan.id,'Durable bitmap schedule store required.');
 assert(typeof recoveryOnly==='boolean'&&plan.receiptMode==='bitmap','Explicit bitmap schedule and recovery mode required.');
 assert(Array.isArray(leaves)&&leaves.length>0&&leaves.length<=4&&new Set(leaves.map(l=>l.recipient)).size===leaves.length);
 const options={...input,plan},intent=bitmapIntentHash(plan,leaves);
 const row=state=>{const r=state.schedules?.[plan.id];assert(r&&bitmapIntentHash(r,leaves)===intent,'Saved bitmap schedule changed.');map(r,'payments');return r;};
 const read=async()=>row(typeof store.readSchedule==='function'?{schedules:{[plan.id]:await store.readSchedule(plan.id)}}:await store.read());
 const validate=(r,attempt)=>{
  requireBitmapPayoutAttempt(attempt,{...options,plan:r});const refs=map(r,'payoutAttempts');
  for(const leaf of attempt.leaves){const ref=refs[leaf.recipient];assert(ref?.version===2&&ref.mode==='bitmap'&&ref.batchId===attempt.messageHash
   &&ref.messageHash===attempt.messageHash&&ref.signature===attempt.signature&&ref.state===attempt.state,'Bitmap batch ownership differs.');
   if(attempt.state==='verified')assert(expiryObjectHash(ref.proof)===expiryObjectHash(attempt.proofs?.[leaf.recipient]),'Bitmap saved member proof differs.');}
 };
 const finish=async attempt=>{
  validate(await read(),attempt);const proofs=await finalizedBitmapPayoutAttempt({...options,attempt});
  assert(proofs,'Bitmap attempt requires exact finalized reconciliation; no replacement authorized.');
  await store.transaction(state=>{const r=row(state),active=map(r,'bitmapPayoutAttempts')[attempt.messageHash];
   assert(active&&expiryObjectHash(active)===expiryObjectHash(attempt),'Bitmap attempt changed during reconciliation.');validate(r,active);
   const completions=attempt.leaves.map(leaf=>[leaf,completedRewardPayment(r.payments?.[leaf.recipient],leaf,proofs[leaf.recipient])]);
   active.state='verified';active.proofs=structuredClone(proofs);r.payments||={};
   for(const[leaf,completed]of completions){r.payoutAttempts[leaf.recipient]={...r.payoutAttempts[leaf.recipient],state:'verified',proof:structuredClone(proofs[leaf.recipient])};
    if(completed.changed)r.payments[leaf.recipient]=completed.record;}
  });return proofs;
 };
 const pending=new Map(),saved=await read(),refs=map(saved,'payoutAttempts'),attempts=map(saved,'bitmapPayoutAttempts');
 assert(Object.keys(attempts).length<=plan.manifest.leaves.length,'Unbounded bitmap attempt inventory.');
 for(const[id,attempt]of Object.entries(attempts)){
  assert(plain(attempt)&&attempt.mode==='bitmap'&&attempt.messageHash===id&&Array.isArray(attempt.leaves)
   &&attempt.leaves.length>0&&attempt.leaves.length<=4&&attempt.leaves.every(l=>plain(l)&&Number.isSafeInteger(l.index)
    &&l.recipient===plan.manifest.leaves[l.index]?.recipient)&&bitmapIntentHash(plan,attempt.leaves)===attempt.intentHash,'Corrupt saved bitmap batch identity.');
  if(attempt.leaves.some(l=>leaves.some(w=>w.recipient===l.recipient))){validate(saved,attempt);pending.set(attempt.messageHash,attempt);}
 }
 for(const leaf of leaves)if(Object.hasOwn(refs,leaf.recipient)){
  const ref=refs[leaf.recipient];assert(ref?.mode==='bitmap'&&pending.has(ref.batchId),'Missing shared bitmap attempt.');}
 if(pending.size||recoveryOnly){const results=new Map();for(const attempt of pending.values()){
   try{for(const[recipient,proof]of Object.entries(await finish(attempt)))results.set(recipient,{...proof,alreadyPaid:true});}
   catch(error){for(const leaf of attempt.leaves)results.set(leaf.recipient,{error});}}
  return leaves.map(leaf=>({leaf,...(results.get(leaf.recipient)?.error?{error:results.get(leaf.recipient).error}:results.has(leaf.recipient)
   ?{result:results.get(leaf.recipient)}:{error:Error('Reconcile the original bitmap group before preparing another batch.')} )}));}
 if(boundary.selected())requireGenerationRewardOriginal(input.generationOriginal);
 assertQaRewardFileNativeSupported(plan.mint);
 assert(typeof submit==='function','Fresh bitmap submission is unavailable.');
 const owner=randomUUID(),leaseMs=180000;
 const owns=r=>{const lease=r.bitmapPreparation;assert(plain(lease)&&lease.owner===owner&&lease.intentHash===intent
  &&Number.isSafeInteger(lease.until)&&lease.until>=Date.now(),'Bitmap preparation ownership expired or changed.');};
 await store.transaction(state=>{const r=row(state),prior=r.bitmapPreparation;
  if(Object.hasOwn(r,'bitmapPreparation'))assert(plain(prior)&&typeof prior.owner==='string'&&/^[a-f0-9]{64}$/.test(prior.intentHash||'')
   &&Number.isSafeInteger(prior.until)&&prior.until>=0,'Corrupt bitmap preparation ownership.');
  assert(!prior||prior.until<Date.now(),'Another bitmap worker owns this preparation.');
  assert(leaves.every(l=>!Object.hasOwn(map(r,'payoutAttempts'),l.recipient)),'Bitmap leaf acquired an original attempt.');
  r.bitmapPreparation={version:1,owner,intentHash:intent,until:Date.now()+leaseMs};});
 const created=new Set();
 const beforeBroadcast=async({rows,...payload})=>{
  const included=rows.map(r=>structuredClone(r.leaf)),tx=Transaction.from(Buffer.from(payload.transactionBase64,'base64'));
  const context=await readCommittedRewardContext(options);
  assert(context.record.bitmap&&context.record.reserved&&included.every(l=>!bitmapPaid(context.record.bitmap,l.index)),'Bitmap batch is no longer unpaid.');
  const [fee,balance]=await Promise.all([input.connection.getFeeForMessage(tx.compileMessage(),'finalized'),input.connection.getBalance(input.currentAuthority,'finalized')]);
  let tokenRentLamports=0,tokenProgram=null;
  if(plan.manifest.asset!=='SOL'){
   const mint=tx.instructions.find(ix=>String(ix.programId)===String(input.programId)).keys[5].pubkey,info=await input.connection.getAccountInfo(mint,'finalized');
   tokenProgram=String(info.owner);const parsed=unpackMint(mint,info,info.owner),extensions=getExtensionTypes(parsed.tlvData).map(getAccountTypeOfMintType).filter(t=>t!==ExtensionType.Uninitialized);
   if(info.owner.equals(TOKEN_2022_PROGRAM_ID))extensions.push(ExtensionType.ImmutableOwner);
   tokenRentLamports=await input.connection.getMinimumBalanceForRentExemption(getAccountLen([...new Set(extensions)]),'finalized');
  }
  assert([fee?.value,balance,tokenRentLamports].every(n=>Number.isSafeInteger(n)&&n>=0)&&fee.value>0
   &&BigInt(balance)>=3000000000n+BigInt(fee.value)+BigInt(tokenRentLamports)*BigInt(included.length),'Protected bitmap authority reserve is unavailable.');
  const before={vault:String(context.vault),reserve:String(context.reserve),originalAuthority:String(context.originalAuthority),slot:context.slot,
   cycleInfo:bitmapAccountSnapshot(context.cycleInfo),reserveInfo:bitmapAccountSnapshot(context.reserveInfo),vaultInfo:bitmapAccountSnapshot(context.vaultInfo),
   feeLamports:fee.value,tokenRentLamports,tokenProgram};
  const attempt={version:1,mode:'bitmap',state:'prepared',cluster:input.cluster,genesisHash:SOLANA_GENESIS[input.cluster],programId:String(input.programId),
   programDataSha256:input.expectedProgramDataSha256,intentHash:bitmapIntentHash(plan,included),before,snapshotHash:expiryObjectHash(before),leaves:included,...payload,
   messageHash:expiryDigest(tx.serializeMessage()),computeUnits:tx.instructions[0].data.readUInt32LE(1)};
  requireBitmapPayoutAttempt(attempt,options);
  await archiveStore.transaction(state=>{const r=row(state),current=map(r,'payoutAttempts'),batches=map(r,'bitmapPayoutAttempts');
   owns(r);
   assert(included.every(l=>!Object.hasOwn(current,l.recipient)),'Another bitmap attempt owns an included leaf.');
   assert(!Object.hasOwn(batches,attempt.messageHash));r.bitmapPayoutAttempts||={};r.payoutAttempts||={};r.bitmapPayoutAttempts[attempt.messageHash]=structuredClone(attempt);
   for(const leaf of included)r.payoutAttempts[leaf.recipient]={version:2,mode:'bitmap',batchId:attempt.messageHash,messageHash:attempt.messageHash,signature:attempt.signature,state:'prepared'};
  });created.add(attempt.messageHash);
  await boundary.current(sourceScope,{phase:'send',messageHash:attempt.messageHash,wireHash:expiryDigest(Buffer.from(attempt.transactionBase64,'base64'))});
 };
 let outcomes;
 try{outcomes=await submit(beforeBroadcast,async()=>owns(await read()));}
 finally{await store.transaction(state=>{const r=row(state);if(r.bitmapPreparation?.owner===owner)delete r.bitmapPreparation;});}
 const results=new Map(outcomes.map(o=>[o.leaf.recipient,o]));
 const current=await read();for(const id of created){const attempt=map(current,'bitmapPayoutAttempts')[id];
  try{const proofs=await finish(attempt);for(const leaf of attempt.leaves)results.set(leaf.recipient,{leaf,result:proofs[leaf.recipient]});}
  catch(error){for(const leaf of attempt.leaves)results.set(leaf.recipient,{leaf,error});}}
 return leaves.map(leaf=>results.get(leaf.recipient));
}
