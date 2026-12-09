import assert from 'node:assert/strict';
import {PublicKey,VersionedTransaction,VersionedMessage} from '@solana/web3.js';
import bs58 from 'bs58';
import nacl from 'tweetnacl';
import {isDeepStrictEqual} from 'node:util';
import {DEVNET_GENESIS_HASH} from './automatic-reward-chain.mjs';
import {allocationAuditHash} from './allocation-audit-hash.mjs';
const BUCKET='communityExecutions',BUDGETS='__mint_budgets_v1';
const plain=value=>value&&typeof value==='object'&&!Array.isArray(value);
const units=value=>{assert(/^(0|[1-9]\d*)$/.test(String(value)),'Exact community mint debit required.');return BigInt(value);};
const safe=value=>{assert(Number.isSafeInteger(value)&&value>=0,'Safe native receipt balance required.');return BigInt(value);};
export function verifyCommunityMintMaximum(row){
 const quote=row.mintDebitQuote;assert(plain(quote)&&quote.kind==='fee-rent-v1'&&units(quote.feeLamports)<=100000n&&units(quote.rentLamports)<=10000000n);
 assert.equal(units(quote.totalLamports),units(quote.feeLamports)+units(quote.rentLamports));assert.equal(row.mintDebitMaximumLamports,quote.totalLamports);
 assert.equal(row.mintDebitMaximumHash,allocationAuditHash({intent:row.intent,quote}),'Saved community debit maximum changed.');return units(quote.totalLamports);
}
export function bindCommunityMintMaximum(row,quote){
 if(row.mintDebitMaximumLamports!==undefined)verifyCommunityMintMaximum(row);
 if(row.signature)assert(isDeepStrictEqual(quote,row.mintDebitQuote),'Signed community debit quote changed.');
 row.mintDebitMaximumLamports=String(quote.totalLamports);row.mintDebitQuote=structuredClone(quote);
 row.mintDebitMaximumHash=allocationAuditHash({intent:row.intent,quote:row.mintDebitQuote});
 verifyCommunityMintMaximum(row);
}
function budgets(state){
 const rows=state[BUCKET]||{};assert(!Object.hasOwn(state,BUCKET)||plain(state[BUCKET]),'Community mint budget journal container is invalid.');
 assert(!Object.hasOwn(rows,BUDGETS)||plain(rows[BUDGETS]),'Community mint budget container is invalid.');return rows[BUDGETS]||{};
}
export function communityMintBudget(state,intent){
 const configs=budgets(state);if(!Object.hasOwn(configs,intent.mint))return null;
 const c=configs[intent.mint];assert(plain(c)&&c.version===1&&c.cluster==='devnet'&&c.genesisHash===DEVNET_GENESIS_HASH&&c.mint===intent.mint);
 for(const name of ['mint','authority','programId'])assert.equal(new PublicKey(c[name]).toBase58(),c[name]);
 assert(/^[a-f0-9]{64}$/.test(c.approvedHash)&&units(c.limitLamports)>0n&&units(c.limitLamports)<=50000000n);
 if(intent.kind==='snapshot-approval-v1'&&intent.action==='approve')return null;
 assert.equal(intent.cluster,c.cluster);for(const name of ['authority','programId','approvedHash'])assert.equal(intent[name],c[name],'Community mint budget identity changed.');return c;
}
// Internal QA-operator primitive only: no HTTP route or public budget setter.
// Publish before graduation so every normal worker sees the same immutable cap.
export async function initializeCommunityMintBudget({store,connection,cluster,mint,authority,programId,approvedHash,limitLamports,archiveBarrierProposalHash}){
 assert.equal(cluster,'devnet');assert.equal(await connection.getGenesisHash(),DEVNET_GENESIS_HASH);
 const config={version:1,cluster,genesisHash:DEVNET_GENESIS_HASH,mint,authority,programId,approvedHash,limitLamports:String(limitLamports)};
 if(archiveBarrierProposalHash!==undefined){assert(/^[a-f0-9]{64}$/.test(archiveBarrierProposalHash));config.archiveBarrierProposalHash=archiveBarrierProposalHash;}
 communityMintBudget({[BUCKET]:{[BUDGETS]:{[mint]:config}}},{...config});
 return store.update(state=>{
  const configs=budgets(state);if(Object.hasOwn(configs,mint)){assert(isDeepStrictEqual(configs[mint],config),'Community mint budget is immutable.');return structuredClone(config);}
  assert(!Object.keys(state[BUCKET]||{}).some(key=>key.startsWith(`community:${mint}:`)),'Existing community attempts cannot be retroactively budgeted.');
  ((state[BUCKET]||={})[BUDGETS]||={})[mint]=config;return structuredClone(config);
 });
}
export function enforceCommunityMintBudget({state,key,intent,total,now}){
 const config=communityMintBudget(state,intent);if(!config)return false;
 let spent=0n;for(const [rowKey,row] of Object.entries(state[BUCKET]||{})){
  if(rowKey===key||!rowKey.startsWith(`community:${config.mint}:`)||rowKey===`community:${config.mint}:approve`)continue;
  assert(plain(row)&&plain(row.intent)&&row.intent.mint===config.mint,'Community mint budget attempt is malformed.');assert(communityMintBudget(state,row.intent));
  if(row.signature){
   const maximum=verifyCommunityMintMaximum(row),proof=row.mintDebitProof;
   if(proof){const actual=verifyCommunityMintDebitEvidence(row);assert(actual<=maximum);spent+=actual;
   }else spent+=maximum; // Includes failed/status-only/ambiguous originals.
  }else if(row.leaseUntil>now&&row.debitReservation)spent+=units(row.debitReservation.totalLamports);
 }
 assert(spent+total<=units(config.limitLamports),'Community execution would exceed the immutable per-mint debit cap.');return true;
}
export function verifyCommunityMintDebitEvidence(row){
 verifyCommunityMintMaximum(row);
 const p=row.mintDebitProof,e=p?.evidence;assert(plain(e)&&p.evidenceHash===allocationAuditHash(e),'Saved community native evidence is missing or corrupt.');
 assert.equal(e.intentHash,allocationAuditHash(row.intent));assert.equal(e.signature,row.signature);assert.equal(e.maximumDebitLamports,row.mintDebitMaximumLamports);
 assert(p.signature===e.signature&&p.payer===row.intent.authority&&p.finalized===true&&Number.isSafeInteger(p.slot)&&p.slot>0&&p.slot===e.slot);
 assert(e.status?.confirmationStatus==='finalized'&&e.status.slot===e.slot&&Object.hasOwn(e.status,'err')&&e.status.err!==undefined
  &&Object.hasOwn(e,'err')&&e.err!==undefined&&isDeepStrictEqual(e.status.err,e.err));
 const bytes=Buffer.from(e.messageBase64,'base64'),message=VersionedMessage.deserialize(bytes),keys=message.staticAccountKeys||message.accountKeys;
 assert.equal(bytes.toString('base64'),e.messageBase64);assert(message.header.numRequiredSignatures===1&&keys[0].equals(new PublicKey(p.payer)));
 assert(nacl.sign.detached.verify(bytes,bs58.decode(e.signature),keys[0].toBytes()));
 assert(Number.isSafeInteger(e.loadedAddressCount)&&e.loadedAddressCount>=0&&e.loadedAddressCount<=256);
 assert(Array.isArray(e.preBalances)&&Array.isArray(e.postBalances)&&e.preBalances.length===keys.length+e.loadedAddressCount&&e.postBalances.length===e.preBalances.length);
 e.preBalances.forEach(safe);e.postBalances.forEach(safe);const debit=safe(e.preBalances[0])-safe(e.postBalances[0]);
 assert(debit>=safe(e.fee)&&debit<=units(row.mintDebitMaximumLamports)&&debit===units(p.payerDebitLamports));return debit;
}
export async function communityMintDebitProof({store,connection,row,failed=false}){
 const state=await store.read();if(!communityMintBudget(state,row.intent))return {required:false};
 const [tx,status]=await Promise.all([connection.getTransaction(row.signature,{commitment:'finalized',maxSupportedTransactionVersion:1}),
  connection.getSignatureStatuses([row.signature],{searchTransactionHistory:true})]);
 const s=status?.value?.[0];if(!tx||!s)return {required:true,proof:null};
 assert.equal(s.confirmationStatus,'finalized');assert(Number.isSafeInteger(tx.slot)&&tx.slot>0&&s.slot===tx.slot);
 assert(Object.hasOwn(s,'err')&&s.err!==undefined&&tx.meta&&Object.hasOwn(tx.meta,'err')&&tx.meta.err!==undefined&&isDeepStrictEqual(s.err,tx.meta.err));
 assert(failed?tx.meta.err!==null:tx.meta.err===null);assert.deepEqual(tx.transaction.signatures,[row.signature]);
 const message=tx.transaction.message,payer=new PublicKey(row.intent.authority),bytes=message.serialize();
 assert(message.header.numRequiredSignatures===1&&message.staticAccountKeys[0].equals(payer));
 assert(nacl.sign.detached.verify(bytes,bs58.decode(row.signature),payer.toBytes()));
 if(row.signedTransaction){const saved=VersionedTransaction.deserialize(Buffer.from(row.signedTransaction,'base64'));
  assert.equal(bs58.encode(saved.signatures[0]),row.signature);assert(Buffer.from(saved.message.serialize()).equals(Buffer.from(bytes)));}
 const count=message.staticAccountKeys.length+(tx.meta.loadedAddresses?.writable?.length||0)+(tx.meta.loadedAddresses?.readonly?.length||0);
 assert(Array.isArray(tx.meta.preBalances)&&Array.isArray(tx.meta.postBalances)&&tx.meta.preBalances.length===count&&tx.meta.postBalances.length===count);
 tx.meta.preBalances.forEach(safe);tx.meta.postBalances.forEach(safe);
 const debit=safe(tx.meta.preBalances[0])-safe(tx.meta.postBalances[0]);assert(debit>=safe(tx.meta.fee)&&debit<=units(row.mintDebitMaximumLamports));
 const evidence={intentHash:allocationAuditHash(row.intent),signature:row.signature,maximumDebitLamports:row.mintDebitMaximumLamports,messageBase64:Buffer.from(bytes).toString('base64'),
  slot:tx.slot,status:s,err:tx.meta.err,fee:tx.meta.fee,loadedAddressCount:count-message.staticAccountKeys.length,preBalances:tx.meta.preBalances,postBalances:tx.meta.postBalances};
 const proof={signature:row.signature,payer:String(payer),finalized:true,slot:tx.slot,payerDebitLamports:String(debit),evidence,evidenceHash:allocationAuditHash(evidence)};
 verifyCommunityMintDebitEvidence({...row,mintDebitProof:proof});return {required:true,proof};
}
