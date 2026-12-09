import assert from 'node:assert/strict';import {isDeepStrictEqual} from 'node:util';import {PublicKey,VersionedTransaction,VersionedMessage} from '@solana/web3.js';import {TOKEN_PROGRAM_ID,TOKEN_2022_PROGRAM_ID,getAssociatedTokenAddressSync} from '@solana/spl-token';import nacl from 'tweetnacl';import bs58 from 'bs58';
import {communityAddresses} from './community-claim-chain.mjs';import {decodeCommunityDrop,buildCloseCommunityDropTransaction} from './community-close-instruction.mjs';
import {allocationAuditHash} from './allocation-audit-hash.mjs';import {verifyCommunityMintDebitEvidence} from './community-mint-budget.mjs';
export const communityCloseRecordIdentity=record=>allocationAuditHash(Object.fromEntries(['cluster','mint','programId','authority','creator','eligibilityMint','tokenProgram','reservedBaseUnits','reservedTokens','fundingSignature','migrationSignature','openingSignature','snapshotBasis','automaticDeliveryVersion','snapshot','manifest','snapshotEvidence','appOwner','remainderOwner'].map(k=>[k,record[k]])));
export function requireCommunityCloseIntent({intent,record,programId,approvedHash}){
 assert(intent?.kind==='community-close-v1'&&intent.action==='close'&&intent.cluster==='devnet'&&(record.cluster||'devnet')==='devnet');
 for(const [field,value] of Object.entries({mint:record.mint,authority:record.authority,programId,approvedHash,root:record.manifest.root,snapshotHash:record.manifest.snapshotHash,tokenProgram:record.tokenProgram,expiresAt:record.manifest.expiresAt,totalBaseUnits:record.reservedBaseUnits,recordIdentityHash:communityCloseRecordIdentity(record)}))assert.deepEqual(intent[field],value,'Close intent differs from its immutable record.');
 assert.equal(record.programId,programId);const drop=communityAddresses({programId,authority:record.authority,mint:record.mint}).drop,asset=new PublicKey(record.mint),token=new PublicKey(record.tokenProgram);
 assert.equal(String(drop),record.manifest.drop);assert.equal(intent.drop,String(drop));assert.equal(intent.sourceToken,String(getAssociatedTokenAddressSync(asset,drop,true,token)));assert.equal(intent.remainderToken,String(getAssociatedTokenAddressSync(asset,new PublicKey(intent.remainderOwner),true,token)));
 for(const name of ['appOwner','remainderOwner'])if(Object.hasOwn(record,name))assert.equal(intent.remainderOwner,record[name]);
 for(const name of ['totalBaseUnits','claimedBaseUnits','unclaimedBaseUnits'])assert(typeof intent[name]==='string'&&/^(0|[1-9]\d*)$/.test(intent[name])&&BigInt(intent[name])<=0xffffffffffffffffn);
 assert.equal(BigInt(intent.claimedBaseUnits)+BigInt(intent.unclaimedBaseUnits),BigInt(intent.totalBaseUnits));
}
export function requireCommunityCloseLifetime(row,message){
 const historical=row.reconciliationOrigin==='legacy-finalized-close-receipt'&&row.journaledBeforeBroadcast===false&&!row.evidence?.journaledBeforeBroadcast;
 if(Object.hasOwn(row,'blockhash'))assert.equal(row.blockhash,message.recentBlockhash,'Close blockhash differs from the retained original.');else assert(historical,'Normal close original lacks its blockhash.');
 if(Object.hasOwn(row,'lastValidBlockHeight'))assert(Number.isSafeInteger(row.lastValidBlockHeight)&&row.lastValidBlockHeight>0,'Close lifetime is invalid.');else assert(historical,'Normal close original lacks its signing lifetime.');
}
export function closeInstructions(intent){return buildCloseCommunityDropTransaction({programId:intent.programId,caller:new PublicKey(intent.authority),drop:new PublicKey(intent.drop),tokenProgram:new PublicKey(intent.tokenProgram),
 decoded:{mint:new PublicKey(intent.mint),appOwner:new PublicKey(intent.remainderOwner)}}).transaction.instructions;}
export function requireCommunityCloseMessage(message,intent){
 const keys=message.staticAccountKeys||message.accountKeys;assert(message.header.numRequiredSignatures===1&&String(keys[0])===intent.authority,'Close authority must be the only payer and signer.');
 assert(!message.addressTableLookups?.length,'Close cannot use unresolved address tables.');
 const actual=(message.instructions||message.compiledInstructions).map(ix=>({program:String(keys[ix.programIdIndex]),keys:Array.from(ix.accounts||ix.accountKeyIndexes,i=>String(keys[i])),data:typeof ix.data==='string'?ix.data:bs58.encode(ix.data)}));
 const instructions=closeInstructions(intent),expected=instructions.map(ix=>({program:String(ix.programId),keys:ix.keys.map(k=>String(k.pubkey)),data:bs58.encode(ix.data)}));assert(isDeepStrictEqual(actual,expected),'Close differs from its frozen instruction accounts or data.');
 assert.deepEqual(keys.map(String).sort(),[...new Set(expected.flatMap(ix=>[ix.program,...ix.keys]))].sort(),'Close has unrelated accounts.');
 const privileges=new Map();for(const ix of instructions){if(!privileges.has(String(ix.programId)))privileges.set(String(ix.programId),{signer:false,writable:false});for(const meta of ix.keys){const previous=privileges.get(String(meta.pubkey))||{signer:false,writable:false};privileges.set(String(meta.pubkey),{signer:previous.signer||meta.isSigner,writable:previous.writable||meta.isWritable});}}
 privileges.set(intent.authority,{signer:true,writable:true});const h=message.header;
 assert.equal(h.numReadonlySignedAccounts,0);assert.equal(h.numReadonlyUnsignedAccounts,[...privileges.values()].filter(p=>!p.signer&&!p.writable).length,'Close readonly privileges differ from the canonical message.');
 keys.forEach((key,index)=>{const signer=index<h.numRequiredSignatures,writable=signer?index<h.numRequiredSignatures-h.numReadonlySignedAccounts:index<keys.length-h.numReadonlyUnsignedAccounts;assert.deepEqual({signer,writable},privileges.get(String(key)),'Close account privilege differs from canonical instructions.');});
}
export function requireCommunityCloseWire(row,intent){
 assert(typeof row?.signedTransaction==='string');const raw=Buffer.from(row.signedTransaction,'base64');assert(raw.length<=1232&&raw.toString('base64')===row.signedTransaction);
 const tx=VersionedTransaction.deserialize(raw);requireCommunityCloseMessage(tx.message,intent);requireCommunityCloseLifetime(row,tx.message);assert.equal(bs58.encode(tx.signatures[0]),row.signature);assert(nacl.sign.detached.verify(tx.message.serialize(),tx.signatures[0],new PublicKey(intent.authority).toBytes()));return tx;
}
export async function readCommunityCloseState({connection,record,programId,authority}){
 assert(record&&(record.cluster||'devnet')==='devnet'&&record.programId===programId&&record.authority===String(authority)&&record.openingSignature,'A verified opened Devnet record is required.');
 const {drop}=communityAddresses({programId,authority,mint:record.mint});assert.equal(String(drop),record.manifest.drop);const info=await connection.getAccountInfo(drop,'finalized');
 assert(info?.owner.equals(new PublicKey(programId))&&!info.executable,'Close drop ownership is invalid.');const data=Buffer.from(info.data||[]),decoded=decodeCommunityDrop(data);
 assert(data[348]===0||data[348]===1);assert(decoded.authority.equals(new PublicKey(authority))&&decoded.mint.equals(new PublicKey(record.mint)));
 assert.equal(data.subarray(168,200).toString('hex'),record.manifest.root);assert.equal(data.subarray(200,232).toString('hex'),record.manifest.snapshotHash);
 assert(Number.isSafeInteger(record.manifest.expiresAt)&&record.manifest.expiresAt>0&&decoded.expiresAt===record.manifest.expiresAt,'Close expiry differs from the frozen manifest.');
 assert.equal(String(decoded.totalAmount),record.reservedBaseUnits);assert(decoded.claimedAmount<=decoded.totalAmount);
 assert.equal(Number(data.readBigUInt64LE(296)),record.snapshot.slot);assert.equal(Number(data.readBigUInt64LE(304)),record.snapshot.slot);
 const mintInfo=await connection.getAccountInfo(new PublicKey(record.mint),'finalized');assert([TOKEN_PROGRAM_ID,TOKEN_2022_PROGRAM_ID].some(p=>mintInfo?.owner.equals(p))&&String(mintInfo.owner)===record.tokenProgram);
 return{decoded,drop,mintInfo};
}
export function communityCloseIntent({record,programId,approvedHash,authority,decoded,drop}){
 const instructions=buildCloseCommunityDropTransaction({programId,caller:new PublicKey(authority),drop,decoded,tokenProgram:new PublicKey(record.tokenProgram)}).transaction.instructions;
 return{kind:'community-close-v1',cluster:'devnet',action:'close',programId,approvedHash,authority:String(authority),mint:record.mint,root:record.manifest.root,snapshotHash:record.manifest.snapshotHash,
  drop:String(drop),sourceToken:String(instructions[1].keys[3].pubkey),remainderToken:String(instructions[1].keys[4].pubkey),remainderOwner:String(decoded.appOwner),tokenProgram:record.tokenProgram,
  expiresAt:decoded.expiresAt,totalBaseUnits:String(decoded.totalAmount),claimedBaseUnits:String(decoded.claimedAmount),unclaimedBaseUnits:String(decoded.totalAmount-decoded.claimedAmount),recordIdentityHash:communityCloseRecordIdentity(record)};
}
export function validateCommunityCloseReceipt({tx,status:s,signature,intent}){
 assert(s?.confirmationStatus==='finalized'&&Object.hasOwn(s,'err')&&s.err!==undefined&&tx.meta&&Object.hasOwn(tx.meta,'err')&&tx.meta.err!==undefined&&Number.isSafeInteger(tx.slot)&&tx.slot>0&&s.slot===tx.slot);
 assert.deepEqual(s.err,tx.meta.err,'Close status and receipt errors differ.');assert(Number.isSafeInteger(tx.blockTime)&&tx.blockTime>0,'A safe close receipt block time is required.');
 const message=tx.transaction.message;requireCommunityCloseMessage(message,intent);assert.deepEqual(tx.transaction.signatures,[signature]);assert(nacl.sign.detached.verify(message.serialize(),bs58.decode(signature),new PublicKey(intent.authority).toBytes()));
 const keys=message.staticAccountKeys||message.accountKeys;assert(Array.isArray(tx.meta.preBalances)&&Array.isArray(tx.meta.postBalances)&&tx.meta.preBalances.length===keys.length&&tx.meta.postBalances.length===keys.length);
 assert([...tx.meta.preBalances,...tx.meta.postBalances,tx.meta.fee].every(v=>Number.isSafeInteger(v)&&v>=0));const debit=tx.meta.preBalances[0]-tx.meta.postBalances[0];assert(Number.isSafeInteger(debit)&&debit>=tx.meta.fee&&tx.meta.postBalances[0]>=3000000000,'Close breached the protected authority reserve.');
 if(s.err!==null){assert.equal(debit,tx.meta.fee);assert.deepEqual(tx.meta.preBalances.slice(1),tx.meta.postBalances.slice(1));assert.deepEqual(tx.meta.preTokenBalances,tx.meta.postTokenBalances);return{failed:true,signature,payerDebitLamports:String(debit)};}
 assert(tx.blockTime>=intent.expiresAt,'Close predates the original expiry.');
 const remainderIndex=keys.findIndex(k=>String(k)===intent.remainderToken);assert(remainderIndex>0);const pre=tx.meta.preBalances[remainderIndex],post=tx.meta.postBalances[remainderIndex];
 assert(pre===0?post>0:post===pre);assert.equal(debit,tx.meta.fee+(pre===0?post:0),'Close native debit differs from its actual fee and new ATA rent.');
 const delta=(address,owner,optional=false)=>{const index=keys.findIndex(k=>String(k)===address);assert(index>=0);const read=(rows,missing)=>{assert(Array.isArray(rows));const r=rows.find(x=>x.accountIndex===index);if(!r&&missing)return 0n;assert(r&&r.mint===intent.mint&&r.owner===owner&&(!r.programId||r.programId===intent.tokenProgram)&&/^\d+$/.test(r.uiTokenAmount?.amount));return BigInt(r.uiTokenAmount.amount);};return read(tx.meta.postTokenBalances,false)-read(tx.meta.preTokenBalances,optional);};
 assert.equal(delta(intent.sourceToken,intent.drop),-BigInt(intent.unclaimedBaseUnits));assert.equal(delta(intent.remainderToken,intent.remainderOwner,true),BigInt(intent.unclaimedBaseUnits));
 const transaction=new VersionedTransaction(message,tx.transaction.signatures.map(s=>bs58.decode(s)));
 const receiptEvidence={version:1,signature,slot:tx.slot,blockTime:tx.blockTime,status:structuredClone(s),messageBase64:Buffer.from(message.serialize()).toString('base64'),
  meta:structuredClone(Object.fromEntries(['err','fee','preBalances','postBalances','preTokenBalances','postTokenBalances'].map(k=>[k,tx.meta[k]])))};
 return{signature,finalized:true,balanceDeltaVerified:true,slot:tx.slot,blockTime:tx.blockTime,unclaimedBaseUnits:intent.unclaimedBaseUnits,remainderOwner:intent.remainderOwner,remainderToken:intent.remainderToken,payerDebitLamports:String(debit),feeLamports:String(tx.meta.fee),transactionBase64:Buffer.from(transaction.serialize()).toString('base64'),receiptEvidence,receiptEvidenceHash:allocationAuditHash(receiptEvidence)};
}
export async function verifyCommunityClose({connection,signature,intent,record}){
 requireCommunityCloseIntent({intent,record,programId:intent.programId,approvedHash:intent.approvedHash});
 const [tx,status,current]=await Promise.all([connection.getTransaction(signature,{commitment:'finalized',maxSupportedTransactionVersion:1}),connection.getSignatureStatuses([signature],{searchTransactionHistory:true}),readCommunityCloseState({connection,record,programId:intent.programId,authority:intent.authority})]);
 if(!tx||!status?.value?.[0])return null;
 assert.deepEqual(communityCloseIntent({record,programId:intent.programId,approvedHash:intent.approvedHash,authority:intent.authority,...current}),intent,'Closed drop changed its frozen identity.');
 const proof=validateCommunityCloseReceipt({tx,status:status.value[0],signature,intent});if(proof.failed)return null;assert(current.decoded.closed,'Close is not finalized on chain.');return proof;
}
// Terminal maintenance history is a CPU recheck of retained complete receipt
// evidence, never a summary/status cache and never permission to sign.
export function verifiedStoredCommunityClose({row,record,programId,approvedHash,budgetRequired=false}){
 try{
  assert(record?.closingSignature&&Number.isFinite(Date.parse(record.closedObservedAt))&&row?.status==='finalized'&&row.signature===record.closingSignature);
  const intent=row.intent;assert(intent?.kind==='community-close-v1'&&intent.action==='close'&&intent.cluster==='devnet'&&intent.programId===programId&&intent.approvedHash===approvedHash&&row.key===`community:${record.mint}:close`);
  requireCommunityCloseIntent({intent,record,programId,approvedHash});
  assert(row.intentHash===allocationAuditHash(intent)&&intent.recordIdentityHash===communityCloseRecordIdentity(record));
  const proof=row.proof,e=proof?.receiptEvidence;assert(e?.version===1&&e.signature===row.signature&&proof.receiptEvidenceHash===allocationAuditHash(e)&&e.messageBase64.length<=1644);
  const raw=Buffer.from(e.messageBase64,'base64');assert(raw.toString('base64')===e.messageBase64&&raw.length<=1232);const message=VersionedMessage.deserialize(raw);requireCommunityCloseLifetime(row,message);
  const rebuilt=validateCommunityCloseReceipt({signature:row.signature,intent,status:e.status,tx:{slot:e.slot,blockTime:e.blockTime,transaction:{message,signatures:[e.signature]},meta:e.meta}});assert(!rebuilt.failed);
  for(const k of ['signature','slot','blockTime','finalized','balanceDeltaVerified','unclaimedBaseUnits','remainderOwner','remainderToken','payerDebitLamports','feeLamports'])assert.deepEqual(proof[k],rebuilt[k]);
  if(row.evidence!==undefined)assert.equal(row.evidenceHash,allocationAuditHash(row.evidence));
  if(budgetRequired||row.mintDebitMaximumLamports!==undefined)assert.equal(String(verifyCommunityMintDebitEvidence(row)),rebuilt.payerDebitLamports);
  return true;
 }catch{return false;}
}
