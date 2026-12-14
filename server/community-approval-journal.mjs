import assert from 'node:assert/strict';
import {createHash} from 'node:crypto';
import {PublicKey,MessageV0,TransactionMessage,VersionedTransaction} from '@solana/web3.js';
import bs58 from 'bs58';
import nacl from 'tweetnacl';
import {communityAddresses,buildCommunitySnapshotApprovalInstruction} from './community-claim-chain.mjs';
import {executeCommunityJournal} from './community-execution-journal.mjs';
import {allocationAuditHash} from './allocation-audit-hash.mjs';
import {DEVNET_GENESIS_HASH} from './automatic-reward-chain.mjs';
import {requireGenerationFinancialBoundary,generationBoundaryHash,generationFinancialBoundarySelected} from './devnet-generation-financial-boundary.mjs';
const amount=value=>{assert(Number.isSafeInteger(value)&&value>=0,'Exact approval balance required.');return BigInt(value);};
const key=value=>new PublicKey(value);
const signatureBytes=value=>Buffer.from(bs58.decode(value));
export function verifySnapshotApprovalAccount({info,record,appOwner,approval}){
 if(!info)return false;
 const program=key(record.programId),authority=key(record.authority),mint=key(record.mint),m=record.manifest;
 const [canonical,bump]=PublicKey.findProgramAddressSync([Buffer.from('snapshot-approval-v1'),authority.toBuffer(),mint.toBuffer()],program);
 assert(canonical.equals(key(approval))&&info.owner?.equals(program)&&info.executable===false,'Snapshot approval identity differs.');
 const b=Buffer.from(info.data||[]);assert.equal(b.length,325);
 assert(b.subarray(0,8).equals(createHash('sha256').update('account:CommunitySnapshotApproval').digest().subarray(0,8)));
 for(const [offset,value] of [[8,authority],[40,record.creator],[72,mint],[104,record.eligibilityMint],[293,appOwner]])assert(b.subarray(offset,offset+32).equals(key(value).toBuffer()));
 assert.equal(b.subarray(136,168).toString('hex'),m.root);assert.equal(b.subarray(168,200).toString('hex'),m.snapshotHash);
 assert(b.subarray(200,264).equals(signatureBytes(m.migrationSignature)));assert.equal(b.readBigUInt64LE(264),BigInt(m.migrationSlot));
 assert.equal(b.readBigInt64LE(272),BigInt(m.migrationBlockTime));assert.equal(b.readBigUInt64LE(280),BigInt(m.totalAmount));
 assert.equal(b.readUInt32LE(288),m.leaves.length);assert.equal(b[292],bump);return true;
}
function approvalMessage(message,instruction){
 assert.equal(message.addressTableLookups.length,0);assert.equal(message.compiledInstructions.length,1);
 const ix=message.compiledInstructions[0],keys=message.staticAccountKeys;
 assert(keys[ix.programIdIndex].equals(instruction.programId));assert(Buffer.from(ix.data).equals(instruction.data));
 assert.deepEqual(Array.from(ix.accountKeyIndexes,i=>String(keys[i])),instruction.keys.map(row=>String(row.pubkey)));
}
function savedWire(row,owner,instruction){
 assert(row?.signature&&row.signedTransaction,'Approval recovery requires its exact original signed wire.');
 const bytes=Buffer.from(row.signedTransaction,'base64'),tx=VersionedTransaction.deserialize(bytes),message=tx.message.serialize();
 assert.equal(bytes.toString('base64'),row.signedTransaction);assert(bytes.length<=1232&&tx.message.header.numRequiredSignatures===1&&tx.message.staticAccountKeys[0].equals(owner));
 assert.equal(bs58.encode(tx.signatures[0]),row.signature);assert(nacl.sign.detached.verify(message,tx.signatures[0],owner.toBytes()),'Approval signature is corrupt.');
 assert.equal(Buffer.from(message).toString('base64'),row.evidence?.messageBase64);assert.equal(tx.message.recentBlockhash,row.blockhash);approvalMessage(tx.message,instruction);return tx;
}
// Uses the same durable journal, RPC-bank liability reservation and original-wire
// recovery as delivery. A signed approval never gets an automatic replacement.
export async function journalSnapshotApproval({connection,store,service,appOwner,mint,approval,record,programId,approvedHash,expiresAt,now=Date.now,generation}){
 record=structuredClone(record);
 assert(store?.read&&store?.update,'Snapshot approval requires durable readable storage.');
 assert.equal(await connection.getGenesisHash(),DEVNET_GENESIS_HASH,'Snapshot approval requires Devnet.');
 assert.equal(record?.mint,mint);assert.equal(record?.programId,programId);assert.equal(record?.snapshotBasis,'pump-migration');
 assert.equal(record?.automaticDeliveryVersion,2);assert.equal(expiresAt,record.manifest.expiresAt);
 assert(Number.isSafeInteger(expiresAt)&&expiresAt>0,'A frozen approval deadline is required.');
 const owner=key(appOwner.publicKey),expected=communityAddresses({programId,authority:record.authority,mint}).approval;
 assert(expected.equals(key(approval)),'Canonical snapshot approval required.');
 const journalKey=`community:${mint}:approve`,intent={kind:'snapshot-approval-v1',cluster:'devnet',approvedHash,programId,authority:String(owner),mint,
  protocolAuthority:record.authority,creator:record.creator,eligibilityMint:record.eligibilityMint,action:'approve',approval:String(expected),
  root:record.manifest.root,snapshotHash:record.manifest.snapshotHash,manifestHash:allocationAuditHash(record.manifest)};
 const state=await store.read();
 assert(!Object.hasOwn(state,'communityExecutions')||state.communityExecutions&&typeof state.communityExecutions==='object'&&!Array.isArray(state.communityExecutions),'Approval journal container is corrupt.');
 const rows=state.communityExecutions||{},hasPrior=Object.hasOwn(rows,journalKey),prior=rows[journalKey];
 assert(!hasPrior||prior&&typeof prior==='object'&&!Array.isArray(prior),'Saved approval row is corrupt.');
 const boundary=(phase,extra={})=>requireGenerationFinancialBoundary({generation,store,mint,operation:'community',intentId:journalKey,intentHash:allocationAuditHash(intent),phase,...extra});
 if(!prior?.signature)await boundary('acquire');
 // Historical proof reconstructs the public ABI directly, without asking a
 // mutation service to approve a quarantined source or touching its signer.
 let instruction;
 if(prior?.signature){
  const message=prior.signedTransaction?VersionedTransaction.deserialize(Buffer.from(prior.signedTransaction,'base64')).message:MessageV0.deserialize(Buffer.from(prior.evidence?.messageBase64||'','base64'));
  const original=TransactionMessage.decompile(message).instructions.find(ix=>ix.programId.equals(key(programId)));
  instruction=buildCommunitySnapshotApprovalInstruction({programId,appOwner:owner,programData:original?.keys[7]?.pubkey,authority:record.authority,creator:record.creator,mint,eligibilityMint:record.eligibilityMint,manifest:record.manifest});
 }else instruction=await service.approvalInstruction({mint,appOwner:String(owner)});
 const canonical=buildCommunitySnapshotApprovalInstruction({programId,appOwner:owner,programData:instruction.keys[7]?.pubkey,authority:record.authority,creator:record.creator,mint,eligibilityMint:record.eligibilityMint,manifest:record.manifest});
 assert(instruction.programId.equals(canonical.programId)&&instruction.data.equals(canonical.data));assert.deepEqual(instruction.keys,canonical.keys,'Approval instruction differs from the frozen snapshot.');
 if(prior){assert.equal(prior.intentHash,allocationAuditHash(intent),'Frozen approval scope changed.');
  assert(!prior.expiredAttempts?.length,'An expired original approval requires operator reconciliation, never replacement.');
  if(prior.signedTransaction)savedWire(prior,owner,instruction);
 }
 const info=await connection.getAccountInfo(expected,'finalized');
 if(info&&!prior?.signature){verifySnapshotApprovalAccount({info,record,appOwner:owner,approval:expected});return 'existing';}
 if(!prior?.signature&&Math.floor(now()/1000)>=expiresAt)throw Error('Snapshot approval window has closed.');
 const prove=async row=>{
  const [tx,status,account]=await Promise.all([connection.getTransaction(row.signature,{commitment:'finalized',maxSupportedTransactionVersion:1}),
   connection.getSignatureStatuses([row.signature],{searchTransactionHistory:true}),connection.getAccountInfo(expected,'finalized')]);
  if(!tx||!status?.value?.[0]||!account)return null;
  const s=status.value[0];assert.equal(s.confirmationStatus,'finalized');assert.equal(s.err,null);assert.equal(tx.meta?.err,null);
  assert(Number.isSafeInteger(tx.slot)&&tx.slot>0&&s.slot===tx.slot);assert.deepEqual(tx.transaction.signatures,[row.signature]);
  const message=tx.transaction.message,bytes=message.serialize();assert.equal(Buffer.from(bytes).toString('base64'),row.evidence?.messageBase64);
  approvalMessage(message,instruction);const actualFee=amount(tx.meta.fee);
  assert(message.header.numRequiredSignatures===1&&message.staticAccountKeys[0].equals(owner));
  assert(nacl.sign.detached.verify(bytes,signatureBytes(row.signature),owner.toBytes()));
  assert(Array.isArray(tx.meta.preBalances)&&Array.isArray(tx.meta.postBalances)&&tx.meta.preBalances.length===message.staticAccountKeys.length&&tx.meta.postBalances.length===message.staticAccountKeys.length);
  tx.meta.preBalances.forEach(amount);tx.meta.postBalances.forEach(amount);
  const debit=amount(tx.meta.preBalances[0])-amount(tx.meta.postBalances[0]);assert(debit>=actualFee&&debit<=2000000n&&debit<=BigInt(row.debitReservation?.totalLamports||row.evidence.maximumDebitLamports));
  const approvalIndex=message.staticAccountKeys.findIndex(k=>k.equals(expected));assert(approvalIndex>0);
  assert.equal(tx.meta.preBalances[approvalIndex],0);assert.equal(debit,actualFee+amount(tx.meta.postBalances[approvalIndex]));
  verifySnapshotApprovalAccount({info:account,record,appOwner:owner,approval:expected});
  return {signature:row.signature,finalized:true,balanceDeltaVerified:true,slot:tx.slot,payerDebitLamports:String(debit)};
 };
 const guarded=new Proxy(connection,{get(target,name){if(name==='sendRawTransaction')return async(wire,options)=>{
   const row=(await store.read()).communityExecutions?.[journalKey];savedWire(row,owner,instruction);assert.equal(Buffer.from(wire).toString('base64'),row.signedTransaction);
   assert(BigInt(row.debitReservation?.totalLamports)<=2000000n,'Saved approval reservation exceeds the 2m cap.');
   await boundary('send',{messageHash:generationBoundaryHash(VersionedTransaction.deserialize(Buffer.from(wire)).message.serialize()),wireHash:generationBoundaryHash(Buffer.from(wire))});
   return target.sendRawTransaction(wire,options);};const value=Reflect.get(target,name,target);return typeof value==='function'?value.bind(target):value;}});
 const result=await executeCommunityJournal({store,connection:guarded,key:journalKey,intent,authority:appOwner,expiresAt,now,reserveLamports:'500000000',prove,generation,reconcileOnly:Boolean(prior?.signature)&&generationFinancialBoundarySelected(generation),
  prepare:async()=>{
   const latest=await connection.getLatestBlockhash('finalized'),rent=await connection.getMinimumBalanceForRentExemption(325,'finalized');
   const tx=new VersionedTransaction(new TransactionMessage({payerKey:owner,recentBlockhash:latest.blockhash,instructions:[instruction]}).compileToV0Message());
   const fee=(await connection.getFeeForMessage(tx.message,'finalized')).value,max=amount(rent)+amount(fee);assert(max<=2000000n,'Snapshot approval exceeds the 2m debit cap.');
   return {transaction:tx,lastValidBlockHeight:latest.lastValidBlockHeight,estimatedRentLamports:String(rent),
    evidence:{messageBase64:Buffer.from(tx.message.serialize()).toString('base64'),maximumDebitLamports:String(max)}};
  }});
 if(result.status==='finalized')return 'approved';
 throw Error(`Snapshot approval original-signature reconciliation pending (${result.status}).`);
}
