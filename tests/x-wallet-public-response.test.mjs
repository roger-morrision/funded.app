// The public X approval response exposes app-first (co-signed) approvals only with a valid app signature.
import test from 'node:test';
import assert from 'node:assert/strict';
import {Keypair,Transaction,TransactionInstruction,PublicKey} from '@solana/web3.js';
import {prepareWalletPaidClaim} from '../server/wallet-paid-claim.mjs';
import {projectXWalletApproval} from '../server/x-wallet-public-response.mjs';

const wallet=Keypair.generate(),authority=Keypair.generate(),mint=Keypair.generate().publicKey.toBase58();
const binding={mint,wallet:wallet.publicKey.toBase58(),authority:authority.publicKey.toBase58(),phases:['automation','vault','funding']};
const instructions=[new TransactionInstruction({programId:new PublicKey('9E7wuzUbNLpauYH5BR6qPmg6mjb5qsZJW96zjLJELfCf'),
 keys:[{pubkey:authority.publicKey,isSigner:true,isWritable:true},{pubkey:wallet.publicKey,isSigner:false,isWritable:true}],data:Buffer.from([1])})];
const unsigned=prepareWalletPaidClaim({instructions,wallet:binding.wallet,blockhash:Keypair.generate().publicKey.toBase58()});
const sign=(base64,signer)=>{const tx=Transaction.from(Buffer.from(base64,'base64'));tx.partialSign(signer);return tx.serialize({requireAllSignatures:false,verifySignatures:false}).toString('base64');};
const request=(transaction,extra={})=>({status:'awaiting-wallet-signature',mode:'x-recipient-wallet-v1',walletApprovalId:'a'.repeat(64),phase:'funding',
 recipient:binding.wallet,wallet:binding.wallet,feePayer:binding.wallet,accountRentPayer:binding.authority,transaction,mint,amountLamports:'255016',plannedRewardLamports:'255016',
 principalPayer:'category-vault',quotedNetworkFeeLamports:'10000',maximumNetworkFeeLamports:'5010000',maximumPriorityFeeLamports:'5000000',maximumWalletDebitLamports:'5010000',
 authorityAccountRentLamports:'1000',authorityAccountRentItems:[{size:121,lamports:1000}],...extra});

test('an unsigned approval is exposed as before',()=>{
 const out=projectXWalletApproval(request(unsigned),binding);
 assert.equal(out.transaction,unsigned);assert.equal(out.authorityPresigned,undefined);
});

test('a co-signed approval is exposed with its flag so the browser keeps the blockhash',()=>{
 const cosigned=sign(unsigned,authority),out=projectXWalletApproval(request(cosigned,{authorityPresigned:true}),binding);
 assert.equal(out.transaction,cosigned);assert.equal(out.authorityPresigned,true);
});

test('a signed approval without the flag, a forged app signature or a wallet signature is refused',()=>{
 assert.throws(()=>projectXWalletApproval(request(sign(unsigned,authority)),binding));
 const forged=Transaction.from(Buffer.from(unsigned,'base64'));forged.signatures[1].signature=Buffer.alloc(64,7);
 assert.throws(()=>projectXWalletApproval(request(forged.serialize({requireAllSignatures:false,verifySignatures:false}).toString('base64'),{authorityPresigned:true}),binding));
 assert.throws(()=>projectXWalletApproval(request(unsigned,{authorityPresigned:true}),binding));
 assert.throws(()=>projectXWalletApproval(request(sign(sign(unsigned,authority),wallet),{authorityPresigned:true}),binding));
});
