import test from 'node:test';
import assert from 'node:assert/strict';
import {Keypair,Transaction,TransactionInstruction,ComputeBudgetProgram,PublicKey} from '@solana/web3.js';
import {prepareWalletPaidClaim} from '../server/wallet-paid-claim.mjs';
import {presignXWalletDraft,completePresignedXWallet,withoutAppSignature,presignedDraftUsable,presignedOriginalExpired} from '../server/x-wallet-presign.mjs';

const wallet=Keypair.generate(),authority=Keypair.generate(),program=new PublicKey('9E7wuzUbNLpauYH5BR6qPmg6mjb5qsZJW96zjLJELfCf');
const blockhash=Keypair.generate().publicKey.toBase58(),otherHash=Keypair.generate().publicKey.toBase58();
const instructions=[ComputeBudgetProgram.setComputeUnitLimit({units:60000}),
 new TransactionInstruction({programId:program,keys:[{pubkey:authority.publicKey,isSigner:true,isWritable:true},{pubkey:wallet.publicKey,isSigner:false,isWritable:true}],data:Buffer.from([1,2,3])})];
const context={wallet:wallet.publicKey.toBase58(),authority:authority.publicKey.toBase58()};
const simulating=(err=null)=>({simulated:0,async simulateTransaction(){this.simulated++;return{context:{slot:10},value:{err}};}});
const walletSigns=base64=>{const tx=Transaction.from(Buffer.from(base64,'base64'));tx.partialSign(wallet);return tx.serialize({requireAllSignatures:false,verifySignatures:false}).toString('base64');};

async function draft(){
 const unsigned=prepareWalletPaidClaim({instructions,wallet:context.wallet,blockhash});
 const signed=await presignXWalletDraft({connection:simulating(),authority,transactionBase64:unsigned,slot:10});
 return{unsigned,signed,saved:{blockhash,presign:signed.presign}};
}

test('the app signs first; the wallet signs last without changing the message',async()=>{
 const {signed,saved}=await draft();
 const shown=Transaction.from(Buffer.from(signed.transaction,'base64'));
 assert.equal(shown.signatures[0].signature,null);
 assert.ok(shown.signatures[1].signature,'app signature present before the wallet approves');
 const done=completePresignedXWallet({signed:walletSigns(signed.transaction),saved,instructions,context});
 assert.ok(done&&done.transaction.verifySignatures());
 assert.equal(done.messageHash,saved.presign.messageHash);
});

test('a wallet that drops the app signature still completes from the stored signature',async()=>{
 const {signed,saved}=await draft();
 const done=completePresignedXWallet({signed:withoutAppSignature(walletSigns(signed.transaction),context.authority),saved,instructions,context});
 assert.ok(done?.transaction.verifySignatures());
});

test('a wallet that changes the message falls back to the old sign-after-approval path',async()=>{
 const {unsigned,saved}=await draft();
 const changed=Transaction.from(Buffer.from(unsigned,'base64'));changed.recentBlockhash=otherHash;changed.partialSign(wallet);
 const wire=changed.serialize({requireAllSignatures:false,verifySignatures:false}).toString('base64');
 assert.equal(completePresignedXWallet({signed:wire,saved,instructions,context}),null);
});

test('an unsigned or foreign-signed approval is refused',async()=>{
 const {signed,saved}=await draft();
 assert.throws(()=>completePresignedXWallet({signed:signed.transaction,saved,instructions,context}));
 const forged=Transaction.from(Buffer.from(signed.transaction,'base64'));forged.signatures[0].signature=Buffer.alloc(64,7);
 assert.throws(()=>completePresignedXWallet({signed:forged.serialize({requireAllSignatures:false,verifySignatures:false}).toString('base64'),saved,instructions,context}));
});

test('the app does not sign when simulation fails',async()=>{
 const unsigned=prepareWalletPaidClaim({instructions,wallet:context.wallet,blockhash});
 await assert.rejects(presignXWalletDraft({connection:simulating({InstructionError:[1,'Custom']}),authority,transactionBase64:unsigned,slot:10}),/simulation failed/);
});

test('renewal and expiry checks',async()=>{
 const at=h=>({getBlockHeight:async()=>h});
 assert.equal(await presignedDraftUsable(at(100),{lastValidBlockHeight:250}),true);
 assert.equal(await presignedDraftUsable(at(200),{lastValidBlockHeight:250}),false);
 const chain=(status,finalized,confirmed)=>({getSignatureStatuses:async()=>({value:[status]}),isBlockhashValid:async(_h,{commitment})=>({value:commitment==='finalized'?finalized:confirmed})});
 assert.equal(await presignedOriginalExpired(chain(null,false,false),{signature:'s',blockhash}),true);
 assert.equal(await presignedOriginalExpired(chain({confirmationStatus:'processed'},false,false),{signature:'s',blockhash}),false);
 assert.equal(await presignedOriginalExpired(chain(null,false,true),{signature:'s',blockhash}),false);
});
