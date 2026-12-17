import assert from 'node:assert/strict';
import {createHash} from 'node:crypto';
import {PublicKey,Transaction,VersionedTransaction} from '@solana/web3.js';
import bs58 from 'bs58';
import nacl from 'tweetnacl';
import {verifyWalletPaidClaim} from './wallet-paid-claim.mjs';
import {signTransaction} from './transaction-signing.mjs';

// X claims, app-signs-first order. The app runs its current checks and adds its
// rent-payer signature when it prepares the approval; the receiving wallet signs
// last and still pays the network fee. After approval nothing is re-checked, so a
// slow RPC can no longer outlast the approval: the server archives and sends.
// The message is fixed by the app signature: a wallet that changes it falls back
// to the earlier sign-after-approval path.
const digest=b=>createHash('sha256').update(b).digest('hex');

// Wallet approvals broadcast on arrival (x-wallet-early-send.mjs), by walletApprovalId,
// so the regular path can archive that original even if its request ended first.
const earlyApprovals=new Map();
export function rememberEarlyApproval(walletApprovalId,signed){
 const now=Date.now();for(const [id,row] of earlyApprovals)if(now-row.at>600000||earlyApprovals.size>=256)earlyApprovals.delete(id);
 earlyApprovals.set(walletApprovalId,{signed,at:now});
}
export const earlyApproval=walletApprovalId=>earlyApprovals.get(walletApprovalId)?.signed;

// Remaining blocks below which a saved co-signed approval is renewed before asking.
export const X_PRESIGN_MIN_REMAINING_BLOCKS=60;

export async function presignXWalletDraft({connection,authority,transactionBase64,slot}){
 const tx=Transaction.from(Buffer.from(transactionBase64,'base64'));
 assert(tx.signatures.length===2&&tx.signatures.every(s=>s.signature===null)&&String(tx.signatures[1].publicKey)===String(authority.publicKey));
 const versioned=VersionedTransaction.deserialize(tx.serialize({requireAllSignatures:false,verifySignatures:false}));
 const simulation=await connection.simulateTransaction(versioned,{commitment:'confirmed',minContextSlot:slot,sigVerify:false,replaceRecentBlockhash:false});
 assert(simulation?.context?.slot>=slot&&simulation.value?.err===null,'Exact X transaction simulation failed.');
 await signTransaction(tx,[authority],{mode:'partial'});
 const sig=tx.signatures[1].signature,message=tx.serializeMessage();
 assert(sig&&nacl.sign.detached.verify(message,sig,authority.publicKey.toBytes())&&tx.signatures[0].signature===null);
 return{transaction:tx.serialize({requireAllSignatures:false,verifySignatures:false}).toString('base64'),
  presign:{authoritySignature:bs58.encode(sig),messageHash:digest(message)}};
}

// Returns the fully signed original when the wallet signed exactly the co-signed
// message, or null when the wallet changed it (the caller then uses the old path).
// The wallet returns the app signature it was given. The wallet check refuses any
// app signature, so it (and the old path) reads the wallet's approval without it.
export function withoutAppSignature(signed,authority){
 assert(typeof signed==='string'&&signed.length<=2400);
 const tx=Transaction.from(Buffer.from(signed,'base64'));
 for(const entry of tx.signatures)if(String(entry.publicKey)===authority)entry.signature=null;
 return tx.serialize({requireAllSignatures:false,verifySignatures:false}).toString('base64');
}

export function completePresignedXWallet({signed,saved,instructions,context}){
 assert(saved?.presign);
 verifyWalletPaidClaim({signedTransaction:withoutAppSignature(signed,context.authority),instructions,wallet:context.wallet,authority:context.authority});
 const tx=Transaction.from(Buffer.from(withoutAppSignature(signed,context.authority),'base64'));
 const message=tx.serializeMessage();
 if(digest(message)!==saved.presign.messageHash||tx.recentBlockhash!==saved.blockhash)return null;
 tx.addSignature(new PublicKey(context.authority),Buffer.from(bs58.decode(saved.presign.authoritySignature)));
 assert(tx.signatures.length===2&&String(tx.signatures[0].publicKey)===context.wallet&&tx.verifySignatures(),'The co-signed X approval is incomplete.');
 const bytes=tx.serialize();
 return{transaction:tx,bytes,signature:bs58.encode(tx.signature),messageHash:digest(message)};
}

// True when a co-signed approval still has enough lifetime to be shown to the wallet.
export async function presignedDraftUsable(connection,saved){
 const height=await connection.getBlockHeight('confirmed');
 assert(Number.isSafeInteger(height)&&height>0);
 return saved.lastValidBlockHeight-height>X_PRESIGN_MIN_REMAINING_BLOCKS;
}

// The wallet-signed original can no longer land: its signature is unknown to the
// cluster and its blockhash is invalid on both finalized and confirmed views.
export async function presignedOriginalExpired(connection,{signature,blockhash}){
 const status=await connection.getSignatureStatuses([signature],{searchTransactionHistory:true});
 if(status?.value?.[0])return false;
 const finalized=await connection.isBlockhashValid(blockhash,{commitment:'finalized'});
 if(finalized?.value!==false)return false;
 const confirmed=await connection.isBlockhashValid(blockhash,{commitment:'confirmed'});
 return confirmed?.value===false;
}
