import assert from 'node:assert/strict';import {PublicKey} from '@solana/web3.js';import nacl from 'tweetnacl';
const refreshed=new WeakSet();
export async function acquireApprovedBuybackLifetime(connection,transaction,{allowFreshSigningLifetime=false,policy}={}){
 assert(allowFreshSigningLifetime===true&&policy==='one-confirmed-after-template-review','One fresh signing lifetime requires explicit root template approval.');
 assert(transaction.signatures.every(signature=>signature.every(byte=>byte===0)),'A signing lifetime cannot change after any signature.');
 assert(!refreshed.has(transaction),'Only once may a reviewed unsigned template acquire its signing lifetime.');refreshed.add(transaction);
 const {context,value}=await connection.getLatestBlockhashAndContext('confirmed');
 assert(Number.isSafeInteger(context?.slot)&&context.slot>=0&&Number.isSafeInteger(value?.lastValidBlockHeight)&&value.lastValidBlockHeight>0);
 assert.equal(new PublicKey(value.blockhash).toBase58(),value.blockhash);transaction.message.recentBlockhash=value.blockhash;
 return{...value,minContextSlot:context.slot,commitment:'confirmed',obtainedAt:new Date().toISOString()};
}
export async function verifyBuybackLifetime(connection,lifetime,{minimumRemainingBlocks=40,deadlineAt,now=Date.now}={}){
 assert(lifetime?.commitment==='confirmed'&&Number.isSafeInteger(lifetime.minContextSlot)&&lifetime.minContextSlot>=0&&Number.isSafeInteger(lifetime.lastValidBlockHeight)&&lifetime.lastValidBlockHeight>0);
 assert(Number.isSafeInteger(minimumRemainingBlocks)&&minimumRemainingBlocks>=1);
 const config={commitment:'confirmed',minContextSlot:lifetime.minContextSlot};
 const [height,validity]=await Promise.all([connection.getBlockHeight(config),connection.isBlockhashValid(lifetime.blockhash,config)]);
 assert(Number.isSafeInteger(height)&&height>=0&&validity?.value===true&&Number.isSafeInteger(validity.context?.slot)&&validity.context.slot>=lifetime.minContextSlot,'Confirmed signing lifetime is invalid or RPC context is stale.');
 const remainingBlocks=lifetime.lastValidBlockHeight-height;assert(remainingBlocks>=minimumRemainingBlocks,'Insufficient remaining block height for protected signing.');
 if(deadlineAt)assert(now()<Date.parse(deadlineAt)-30000,'Original QA signing deadline expired.');
 return{height,remainingBlocks,validityContextSlot:validity.context.slot,checkedAt:new Date(now()).toISOString()};
}
export function hasValidBuybackAuthoritySignature(transaction,authority){
 const index=transaction.message.staticAccountKeys.findIndex(key=>key.equals(new PublicKey(authority.publicKey)));
 assert(index>=0&&index<transaction.message.header.numRequiredSignatures,'Authority is not a required signer.');const signature=transaction.signatures[index];
 if(signature.every(byte=>byte===0))return false;
 assert(nacl.sign.detached.verify(transaction.message.serialize(),signature,new PublicKey(authority.publicKey).toBytes()),'An existing authority signature cannot be replaced.');return true;
}
