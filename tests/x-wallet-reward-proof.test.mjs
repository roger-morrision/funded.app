import test from 'node:test';
import assert from 'node:assert/strict';
import {Keypair,Transaction,ComputeBudgetProgram} from '@solana/web3.js';
import {buildRewardManifest} from '../reward-merkle.js';
import {xWalletContext,xWalletStageTransaction,inspectXWalletStage,requireXWalletOriginal} from '../server/x-wallet-reward-proof.mjs';

const pair=n=>Keypair.fromSeed(new Uint8Array(32).fill(n));
const authority=pair(33),wallet=pair(38),program=pair(1).publicKey,mint=pair(3).publicKey;
const manifest=buildRewardManifest({cycleId:'a'.repeat(64),asset:'SOL',allocations:[{recipient:String(wallet.publicKey),amount:'200000'}]});
const plan={id:'direct:x:original-source',kind:'x',cluster:'devnet',mint:String(mint),asset:'SOL',sourceId:'original-source',fundingSignature:'original-finalized-funding',cutoffAt:1000,payoutAt:1000,manifest,
 feePayerMode:'recipient-wallet-v1',xClaim:{wallet:String(wallet.publicKey),userId:'synthetic-X-owner',sourceHash:'b'.repeat(64)}};
const context=xWalletContext(plan,{programId:String(program),authority:String(authority.publicKey),programDataSha256:'c'.repeat(64)});
test('fixed X stages bind the complete immutable source, wallet and exact ordinary reward ABI',()=>{
 for(const phase of ['vault','reserve','cycle','payout']){
  const tx=xWalletStageTransaction({plan,context,phase,blockhash:String(pair(91).publicKey)});
  assert.equal(String(tx.feePayer),String(wallet.publicKey));
  assert.equal(inspectXWalletStage(tx,{plan,context}).phase,phase);
  assert.deepEqual(tx.compileMessage().accountKeys.slice(0,2).map(String),[String(wallet.publicKey),String(authority.publicKey)]);
 }
 assert.throws(()=>xWalletContext({...plan,kind:'holder'},{programId:String(program),authority:String(authority.publicKey),programDataSha256:'c'.repeat(64)}));
 assert.throws(()=>xWalletContext({...plan,xClaim:{...plan.xClaim,wallet:String(authority.publicKey)}},{programId:String(program),authority:String(authority.publicKey),programDataSha256:'c'.repeat(64)}));
});
test('exact two-signature original accepts existing bounded priority policy and rejects changed source, signer, message and fee payer',()=>{
 const tx=xWalletStageTransaction({plan,context,phase:'payout',blockhash:String(pair(91).publicKey)});tx.instructions.unshift(ComputeBudgetProgram.setComputeUnitLimit({units:200000}));tx.partialSign(wallet,authority);
 const attempt={version:1,schema:'x-recipient-wallet-original-v1',phase:'payout',contextHash:context.hash,transactionBase64:tx.serialize().toString('base64'),blockhash:tx.recentBlockhash,lastValidBlockHeight:999,feeLamports:10000,rentLamports:1000};
 const out=requireXWalletOriginal(attempt,{plan,context});assert.equal(out.phase,'payout');
 for(const change of[a=>a.contextHash='d'.repeat(64),a=>a.blockhash=String(pair(92).publicKey),a=>a.phase='cycle']){const a=structuredClone(attempt);change(a);assert.throws(()=>requireXWalletOriginal(a,{plan,context}));}
 const other=Transaction.from(tx.serialize());other.feePayer=authority.publicKey;other.signatures=[];other.sign(authority);assert.throws(()=>requireXWalletOriginal({...attempt,transactionBase64:other.serialize().toString('base64')},{plan,context}));
 const changed=structuredClone(plan);changed.manifest.totalAmount='199999';assert.throws(()=>requireXWalletOriginal(attempt,{plan:changed,context}));
});
