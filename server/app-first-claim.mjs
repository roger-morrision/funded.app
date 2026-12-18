import assert from 'node:assert/strict';
import {createHash} from 'node:crypto';
import {PublicKey,Transaction,VersionedTransaction} from '@solana/web3.js';
import bs58 from 'bs58';
import nacl from 'tweetnacl';
import {signTransaction} from './transaction-signing.mjs';
import {prepareWalletPaidClaim,walletFeeShortfall,walletFeeShortfallError,walletSignatureRequest} from './wallet-paid-claim.mjs';

// Manual claims, app-signs-first order. The app runs its checks, simulates and adds its
// own signatures when it prepares the claim; the receiving wallet signs last and pays the
// network fee. After the wallet approves, the server only checks the message is the one
// it signed, keeps the full transaction, and sends it: nothing slow runs in between.
//
// Replacement rule: a plain transfer has no on-chain guard against paying twice, so a
// prepared claim is replaced only after its blockhash expired on every view AND the
// wallet's recent history shows it never landed.
export const digest=bytes=>createHash('sha256').update(bytes).digest('hex');
// Remaining blocks below which a prepared claim is not shown to the wallet again.
export const MIN_REMAINING_BLOCKS=45;

export async function appSignFirst({connection,transaction,signers,slot,lastValidBlockHeight,simulate=true}){
 assert(transaction instanceof Transaction&&transaction.feePayer&&transaction.recentBlockhash,'Prepared claim transaction required.');
 assert(Number.isSafeInteger(lastValidBlockHeight)&&lastValidBlockHeight>0&&Number.isSafeInteger(slot)&&slot>0);
 const keys=signers.map(s=>String(s.publicKey));
 const unsigned=Transaction.from(transaction.serialize({requireAllSignatures:false,verifySignatures:false}));
 assert(unsigned.signatures.every(s=>s.signature===null)&&!keys.includes(String(unsigned.feePayer)));
 if(simulate){
  const versioned=VersionedTransaction.deserialize(unsigned.serialize({requireAllSignatures:false,verifySignatures:false}));
  const result=await connection.simulateTransaction(versioned,{commitment:'confirmed',...(slot?{minContextSlot:slot}:{}),sigVerify:false,replaceRecentBlockhash:false});
  if(result?.value?.err!==null)throw Object.assign(Error('This claim cannot be paid right now (simulation failed). Try again shortly.'),{status:409,code:'CLAIM_SIMULATION_FAILED',detail:result?.value?.err??null});
 }
 await signTransaction(unsigned,signers,{mode:'partial'});
 const message=unsigned.serializeMessage(),signatures=[];
 for(const key of keys){
  const entry=unsigned.signatures.find(s=>String(s.publicKey)===key);
  assert(entry?.signature&&nacl.sign.detached.verify(message,entry.signature,new PublicKey(key).toBytes()),'App claim signature is invalid.');
  signatures.push({publicKey:key,signature:bs58.encode(entry.signature)});
 }
 assert(unsigned.signatures.find(s=>s.publicKey.equals(unsigned.feePayer))?.signature===null);
 return{transaction:unsigned.serialize({requireAllSignatures:false,verifySignatures:false}).toString('base64'),
  presign:{messageHash:digest(message),signatures,blockhash:unsigned.recentBlockhash,lastValidBlockHeight,wallet:String(unsigned.feePayer),slot}};
}

// The wallet's approval without the app signatures it was given back.
export function withoutAppSignatures(signed,keys){
 assert(typeof signed==='string'&&signed.length<=2400&&/^[A-Za-z0-9+/]+={0,2}$/.test(signed),'The signed claim has an invalid encoding.');
 const tx=Transaction.from(Buffer.from(signed,'base64'));
 for(const entry of tx.signatures)if(keys.includes(String(entry.publicKey)))entry.signature=null;
 return tx.serialize({requireAllSignatures:false,verifySignatures:false}).toString('base64');
}

// Completes the claim when the wallet signed exactly the prepared message. Throws when
// the wallet changed it: there is no sign-after-approval path any more.
export function completeAppFirst({signed,presign}){
 const keys=presign.signatures.map(s=>s.publicKey);
 const tx=Transaction.from(Buffer.from(withoutAppSignatures(signed,keys),'base64'));
 const message=tx.serializeMessage();
 if(digest(message)!==presign.messageHash||tx.recentBlockhash!==presign.blockhash||String(tx.feePayer)!==presign.wallet)
  throw Object.assign(Error('Your wallet changed this claim, so it was not sent. Claim again and approve it without changes.'),{status:409,code:'WALLET_CLAIM_CHANGED'});
 const walletSig=tx.signatures.find(s=>String(s.publicKey)===presign.wallet)?.signature;
 if(!walletSig||!nacl.sign.detached.verify(message,walletSig,new PublicKey(presign.wallet).toBytes()))
  throw Object.assign(Error('The claiming wallet has not signed this claim.'),{status:403});
 for(const s of presign.signatures)tx.addSignature(new PublicKey(s.publicKey),Buffer.from(bs58.decode(s.signature)));
 assert(tx.verifySignatures(),'The prepared claim is incomplete.');
 const bytes=tx.serialize();
 return{transaction:tx,bytes,transactionBase64:bytes.toString('base64'),signature:bs58.encode(tx.signature),messageHash:presign.messageHash};
}

// Prepared claims are shown to the wallet only with enough lifetime left to approve them.
export async function remainingBlocks(connection,presign){
 const height=await connection.getBlockHeight('confirmed');
 assert(Number.isSafeInteger(height)&&height>0);
 return presign.lastValidBlockHeight-height;
}

export async function blockhashExpired(connection,blockhash){
 const finalized=await connection.isBlockhashValid(blockhash,{commitment:'finalized'});
 if(finalized?.value!==false)return false;
 const confirmed=await connection.isBlockhashValid(blockhash,{commitment:'confirmed'});
 return confirmed?.value===false;
}

// Looks for the prepared message among the wallet's recent transactions. The wallet is
// the fee payer of every claim, so a landed claim is always in its history.
export async function preparedClaimLanded(connection,presign,{limit=100}={}){
 const rows=await connection.getSignaturesForAddress(new PublicKey(presign.wallet),{limit},'confirmed');
 assert(Array.isArray(rows)&&Number.isSafeInteger(presign.slot));
 // Newest first. Anything before the claim was prepared cannot be it; if the page never
 // reaches that slot, the history is too busy to prove absence and nothing is replaced.
 if(rows.length===limit&&!(rows.at(-1)?.slot<presign.slot))throw Object.assign(Error('Claim history is too busy to check. Try again shortly.'),{status:503,retryable:true});
 for(const row of rows){
  if(!(row.slot>=presign.slot))break;
  const tx=await connection.getTransaction(row.signature,{commitment:'confirmed',maxSupportedTransactionVersion:0});
  if(!tx)throw Object.assign(Error('Claim history is not available yet. Try again shortly.'),{status:503,retryable:true});
  const message=tx.transaction.message.serialize?Buffer.from(tx.transaction.message.serialize()):null;
  if(message&&digest(message)===presign.messageHash)return{signature:row.signature,err:tx.meta?.err??null,slot:tx.slot};
 }
 return null;
}

// A prepared claim may be replaced only when it can no longer land and never did.
export async function preparedClaimReplaceable(connection,presign){
 if(!await blockhashExpired(connection,presign.blockhash))return{replaceable:false,reason:'still-valid'};
 const landed=await preparedClaimLanded(connection,presign);
 return landed?{replaceable:false,reason:'landed',landed}:{replaceable:true};
}

export async function sendExact(connection,bytes){
 try{await connection.sendRawTransaction(bytes,{skipPreflight:true,preflightCommitment:'confirmed',maxRetries:5});return true;}
 catch{return false;/* Unknown outcome: the same bytes are sent again on later checks. */}
}

// The claim request the wallet sees, already carrying the app's signatures. One entry in
// `presigns` per transaction, kept by the caller to complete the wallet's approval.
export async function appFirstClaimRequest({claimRead,wallet,instructions,signers,batches=null,extraLamports=0n,details}){
 let latest,slot,shortfall;
 try{[latest,slot,shortfall]=await claimRead(({connection})=>Promise.all([connection.getLatestBlockhash('confirmed'),connection.getSlot('confirmed'),
  walletFeeShortfall({connection,wallet,signatures:(1+signers.length)*(batches?.length||1),extraLamports})]));}
 catch{return{response:[503,{error:'A recent blockhash is unavailable. Retry shortly.',retryable:true}],presigns:[]};}
 if(shortfall>0n){const error=walletFeeShortfallError(shortfall);return{response:[error.status,error],presigns:[]};}
 const presigns=[],encoded=[];
 try{for(const items of batches||[instructions]){
  const transaction=Transaction.from(Buffer.from(prepareWalletPaidClaim({instructions:items,wallet,blockhash:latest.blockhash}),'base64'));
  const signed=await claimRead(({connection})=>appSignFirst({connection,transaction,signers,slot,lastValidBlockHeight:latest.lastValidBlockHeight}));
  presigns.push(signed.presign);encoded.push(signed.transaction);
 }}catch(error){logPreparationFailure(details,error);throw error;}
 return{presigns,response:[202,walletSignatureRequest({...details,authorityPresigned:true,lastValidBlockHeight:latest.lastValidBlockHeight,
  ...(batches?{transactions:encoded}:{transaction:encoded[0]})})]};
}

// Callers answer an unexpected preparation error with a generic retryable 503, so the
// underlying cause is logged here (no URLs, keys or transaction bytes).
const redactUrls=text=>String(text??'').replace(/https?:\/\/[^\s"']+/g,'[redacted-url]');
function logPreparationFailure(details,error){
 if(error?.status)return;
 const at=String(error?.stack||'').split('\n').slice(1,4).map(line=>line.trim()).join(' | ');
 console.warn(JSON.stringify({event:'recipient_claim_preparation_failed',mint:details?.mint,kind:details?.kind,
  level:details?.level,recipient:details?.recipient,name:error?.name,code:error?.code,
  reason:redactUrls(error?.message).slice(0,400),at:redactUrls(at).slice(0,400)}));
}
