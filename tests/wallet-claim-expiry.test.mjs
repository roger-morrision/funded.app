import test from 'node:test';
import assert from 'node:assert/strict';
import {Keypair,SystemProgram,Transaction} from '@solana/web3.js';
import {walletClaimExpiry} from '../server/wallet-paid-claim.mjs';

const connection=(valid,height=100)=>({isBlockhashValid:async()=>({value:valid}),getBlockHeight:async()=>height});
const blockhash=Keypair.generate().publicKey.toBase58();

test('an app-first claim checked by blockhash reports its lifetime', async()=>{
  const result=await walletClaimExpiry(connection(true,123),blockhash);
  assert.ok(result,'a valid blockhash is not expired');
  assert.equal(await walletClaimExpiry(connection(false),blockhash),null,'an expired blockhash returns null');
});

test('a wallet-paid transaction that was never verified is refused as changed', async()=>{
  const wallet=Keypair.generate().publicKey;
  const tx=new Transaction({feePayer:wallet,recentBlockhash:blockhash})
    .add(SystemProgram.transfer({fromPubkey:wallet,toPubkey:Keypair.generate().publicKey,lamports:1}));
  await assert.rejects(walletClaimExpiry(connection(true),tx),{status:409,code:'WALLET_CLAIM_CHANGED'});
});
