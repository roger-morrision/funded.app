import test from 'node:test';
import assert from 'node:assert/strict';
import {Keypair,Transaction,SystemProgram,TransactionMessage,VersionedTransaction} from '@solana/web3.js';
import nacl from 'tweetnacl';
import bs58 from 'bs58';
import {signTransaction,sendAndConfirmSigned} from '../server/transaction-signing.mjs';
import {cosignLaunchRouter} from '../server/launch-router-cosign.mjs';
const selected=async work=>{const name='FUNDED_DEVNET_GENERATION_PRICE_RESIDENT',before=process.env[name];try{process.env[name]='true';await work();}finally{if(before===undefined)delete process.env[name];else process.env[name]=before;}};
const key=n=>Keypair.fromSeed(new Uint8Array(32).fill(n)),payer=key(93),recipient=key(94).publicKey;
const transaction=()=>new Transaction({feePayer:payer.publicKey,recentBlockhash:String(recipient)}).add(SystemProgram.transfer({fromPubkey:payer.publicKey,toPubkey:recipient,lamports:1}));

test('selected generic transaction primitives refuse before signer option lifetime or RPC getters',async()=>{
 await selected(async()=>{let reads=0;const signer={};Object.defineProperty(signer,'remoteSign',{get(){reads++;throw Error('SIGNER READ');}});const options={};Object.defineProperty(options,'mode',{get(){reads++;throw Error('OPTIONS READ');}});await assert.rejects(signTransaction(transaction(),[signer],options),{code:'DEVNET_GENERATION_LEGACY_SIGNER_UNAVAILABLE'});const tx={};Object.defineProperty(tx,'recentBlockhash',{get(){reads++;throw Error('LIFETIME READ');}});const connection={};Object.defineProperty(connection,'getLatestBlockhash',{get(){reads++;throw Error('RPC READ');}});await assert.rejects(sendAndConfirmSigned(connection,tx,[signer],{}),{code:'DEVNET_GENERATION_LEGACY_SIGNER_UNAVAILABLE'});assert.equal(reads,0);});
});
test('selected direct launch cosign refuses before signer and message getters outside its guarded route',async()=>{
 await selected(async()=>{let reads=0;const options={};for(const name of['signer','messageBase64','protocolSplit'])Object.defineProperty(options,name,{enumerable:true,get(){reads++;throw Error('UNOWNED COSIGN READ');}});await assert.rejects(cosignLaunchRouter(options),{code:'DEVNET_GENERATION_LEGACY_SIGNER_UNAVAILABLE'});assert.equal(reads,0);});
});
test('inactive generic transaction signing preserves real local and remote signatures for legacy and versioned messages',async()=>{
 const remote={publicKey:payer.publicKey,remoteSign:async bytes=>nacl.sign.detached(bytes,payer.secretKey)};for(const signer of[payer,remote])for(const version of['legacy','v0']){const tx=version==='legacy'?transaction():new VersionedTransaction(new TransactionMessage({payerKey:payer.publicKey,recentBlockhash:String(recipient),instructions:transaction().instructions}).compileToV0Message());await signTransaction(tx,[signer]);const bytes=version==='legacy'?tx.serializeMessage():tx.message.serialize(),signature=version==='legacy'?tx.signature:tx.signatures[0];assert(nacl.sign.detached.verify(bytes,signature,payer.publicKey.toBytes()));}
});
test('inactive generic send retains one exact signed wire and original confirmation lifetime',async()=>{
 const calls=[],tx=transaction();tx.recentBlockhash=undefined;const connection={async getLatestBlockhash(){calls.push('lifetime');return{blockhash:String(recipient),lastValidBlockHeight:200};},async sendRawTransaction(bytes){calls.push('send');const parsed=Transaction.from(bytes);assert(parsed.verifySignatures());assert.equal(parsed.recentBlockhash,String(recipient));return bs58.encode(parsed.signature);},async confirmTransaction(strategy){calls.push('confirm');assert.equal(strategy.blockhash,String(recipient));assert.equal(strategy.lastValidBlockHeight,200);return{value:{err:null}};}};const signature=await sendAndConfirmSigned(connection,tx,[payer],{commitment:'finalized'});assert.equal(signature,bs58.encode(tx.signature));assert.deepEqual(calls,['lifetime','send','confirm']);
});
