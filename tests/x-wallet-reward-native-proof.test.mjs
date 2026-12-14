import test from 'node:test';import assert from 'node:assert/strict';
import {createHash} from 'node:crypto';import {Keypair} from '@solana/web3.js';import bs58 from 'bs58';
import {buildRewardManifest} from '../reward-merkle.js';
import {devnetPayoutContext} from './readiness/devnet-payout-context.mjs';
import {xWalletContext,xWalletStageTransaction,xWalletAddresses,verifyXWalletReceipt} from '../server/x-wallet-reward-proof.mjs';
const pair=n=>Keypair.fromSeed(new Uint8Array(32).fill(n));
function fixture({failed=false}={}){
 const bank=devnetPayoutContext(),authority=pair(33),wallet=pair(38),program=String(bank.expected.programId),mint=String(bank.expected.mint);
 const manifest=buildRewardManifest({cycleId:'a'.repeat(64),asset:'SOL',allocations:[{recipient:String(wallet.publicKey),amount:'200000'}]});
 const plan={id:'direct:x:source',kind:'x',cluster:'devnet',mint,asset:'SOL',sourceId:'source',fundingSignature:'original-finalized-funding',cutoffAt:1000,payoutAt:1000,manifest,feePayerMode:'recipient-wallet-v1',xClaim:{wallet:String(wallet.publicKey),userId:'synthetic-X-owner',sourceHash:'b'.repeat(64)}};
 const context=xWalletContext(plan,{programId:program,authority:String(authority.publicKey),programDataSha256:bank.release.programDataSha256}),a=xWalletAddresses(plan,context);
 const tx=xWalletStageTransaction({plan,context,phase:'payout',blockhash:String(pair(91).publicKey)});tx.sign(wallet,authority);const message=tx.compileMessage(),keys=message.accountKeys.map(String);
 const pre=keys.map(k=>k===String(a.payment)?0:4000000000),post=[...pre],add=(address,n)=>{post[keys.indexOf(String(address))]+=n;};
 const error=failed?{InstructionError:[0,'SyntheticFailure']}:null;add(wallet.publicKey,-10000);if(!failed){add(authority.publicKey,-1000);add(a.payment,1000);add(a.vault,-200000);add(wallet.publicKey,200000);}
 const receipt={slot:600,transaction:{message,signatures:tx.signatures.map(s=>bs58.encode(s.signature))},meta:{err:error,fee:10000,preBalances:pre,postBalances:post}};
 const data=Buffer.alloc(100);createHash('sha256').update('account:RewardPayment').digest().subarray(0,8).copy(data);a.cycle.toBuffer().copy(data,8);wallet.publicKey.toBuffer().copy(data,40);data.writeBigUInt64LE(200000n,72);data.writeUInt32LE(0,80);data.writeBigInt64LE(1001n,84);data.writeBigUInt64LE(200000n,92);
 const read=bank.connection.getAccountInfoAndContext;
 const connection={...bank.connection,getSignatureStatuses:async()=>({context:{slot:600},value:[{slot:600,confirmationStatus:'finalized',err:receipt.meta.err}]}),getTransaction:async()=>receipt,
  getAccountInfoAndContext:async(address,config)=>String(address)===String(a.payment)?{context:{slot:600},value:{owner:a.program,executable:false,lamports:1000,data}}:read(address,config)};
 const attempt={version:1,schema:'x-recipient-wallet-original-v1',phase:'payout',contextHash:context.hash,transactionBase64:tx.serialize().toString('base64'),blockhash:tx.recentBlockhash,lastValidBlockHeight:999,feeLamports:10000,rentLamports:1000};
 return{plan,context,attempt,connection,receipt,keys,data,a,verify:()=>verifyXWalletReceipt({connection,plan,context,attempt})};
}
test('actual signed original proves gross reward, user fee debit, net user credit and separate authority rent',async t=>{
 t.mock.method(globalThis,'fetch',async()=>assert.fail('No external network.'));const f=fixture(),p=await f.verify();
 assert.equal(p.grossRewardLamports,'200000');assert.equal(p.networkFeeLamports,'10000');assert.equal(p.netRecipientCreditLamports,'190000');assert.equal(p.authorityAccountRentLamports,'1000');
 assert.equal(p.feePayer,f.context.wallet);assert.equal(p.amountReceived,'200000');assert.equal(p.xWalletTransactionVerified,true);
});
test('wallet fee or authority rent cannot be reassigned or subsidized; receipt and deployed bytes remain exact',async()=>{
 for(const mutate of[
  f=>{const i=f.keys.indexOf(f.context.wallet);f.receipt.meta.postBalances[i]--;},
  f=>{const w=f.keys.indexOf(f.context.wallet),a=f.keys.indexOf(f.context.authority);f.receipt.meta.postBalances[w]-=1000;f.receipt.meta.postBalances[a]+=1000;},
  f=>{f.receipt.meta.fee++;},f=>{f.data.writeBigUInt64LE(199999n,92);},
  f=>{f.context.programDataSha256='d'.repeat(64);}
 ]){const f=fixture();mutate(f);await assert.rejects(f.verify());}
});
test('finalized on-chain failure retains exact original status and actual fee without claiming reward payment',async()=>{
 const f=fixture({failed:true}),p=await f.verify();assert.equal(p.failed,true);assert.deepEqual(p.error,{InstructionError:[0,'SyntheticFailure']});assert.equal(p.networkFeeLamports,'10000');assert.equal(p.grossRewardLamports,'0');assert.equal(p.netRecipientCreditLamports,'-10000');assert.equal(p.authorityAccountRentLamports,'0');assert.equal(p.xWalletTransactionVerified,undefined);
});
