import test from 'node:test';import assert from 'node:assert/strict';import {Keypair,TransactionMessage,VersionedTransaction,SystemProgram} from '@solana/web3.js';import bs58 from 'bs58';
import {submitV3BuybackTransaction} from '../server/v3-buyback-transaction.mjs';
const lifetime=await import('../server/buyback-signing-lifetime.mjs').catch(()=>({}));
const key=n=>Keypair.fromSeed(new Uint8Array(32).fill(n));
const transaction=()=>new VersionedTransaction(new TransactionMessage({payerKey:key(1).publicKey,recentBlockhash:String(key(3).publicKey),instructions:[SystemProgram.transfer({fromPubkey:key(1).publicKey,toPubkey:key(2).publicKey,lamports:1})]}).compileToV0Message());
test('near-expiry confirmed blockhash is rejected by remaining block height before any authority signing',async()=>{
 assert.equal(typeof lifetime.verifyBuybackLifetime,'function');let sign=0;
 const connection={getBlockHeight:async config=>{assert.deepEqual(config,{commitment:'confirmed',minContextSlot:100});return 145;},isBlockhashValid:async(hash,config)=>{assert.equal(config.commitment,'confirmed');return{context:{slot:101},value:true};}};
 await assert.rejects((async()=>{await lifetime.verifyBuybackLifetime(connection,{blockhash:String(key(3).publicKey),lastValidBlockHeight:150,minContextSlot:100,commitment:'confirmed'},{minimumRemainingBlocks:40});sign++;})(),/remaining block/);assert.equal(sign,0);
});
test('one fresh confirmed lifetime requires explicit template-review policy and no existing signature',async()=>{
 assert.equal(typeof lifetime.acquireApprovedBuybackLifetime,'function');let calls=0;const connection={getLatestBlockhashAndContext:async commitment=>{calls++;assert.equal(commitment,'confirmed');return{context:{slot:100},value:{blockhash:String(key(4).publicKey),lastValidBlockHeight:250}};}};
 const tx=transaction(),before=tx.message.serialize();await assert.rejects(lifetime.acquireApprovedBuybackLifetime(connection,tx,{}));assert.equal(calls,0);
 const result=await lifetime.acquireApprovedBuybackLifetime(connection,tx,{allowFreshSigningLifetime:true,policy:'one-confirmed-after-template-review'});
 assert.equal(result.minContextSlot,100);assert.equal(result.lastValidBlockHeight,250);assert.equal(tx.message.recentBlockhash,String(key(4).publicKey));
 const expected=transaction();expected.message.recentBlockhash=String(key(4).publicKey);assert.deepEqual(tx.message.serialize(),expected.message.serialize());assert.notDeepEqual(tx.message.serialize(),before);
 await assert.rejects(lifetime.acquireApprovedBuybackLifetime(connection,tx,{allowFreshSigningLifetime:true,policy:'one-confirmed-after-template-review'}),/once/);assert.equal(calls,1);
 const signed=transaction();signed.sign([key(1)]);await assert.rejects(lifetime.acquireApprovedBuybackLifetime(connection,signed,{allowFreshSigningLifetime:true,policy:'one-confirmed-after-template-review'}),/signature/);assert.equal(calls,1);
});
test('confirmed lifetime context fence rejects a stale backend or invalid blockhash',async()=>{
 assert.equal(typeof lifetime.verifyBuybackLifetime,'function');for(const bad of ['context','invalid']){const connection={getBlockHeight:async()=>100,isBlockhashValid:async()=>({context:{slot:bad==='context'?99:101},value:bad!=='invalid'})};await assert.rejects(lifetime.verifyBuybackLifetime(connection,{blockhash:String(key(3).publicKey),lastValidBlockHeight:250,minContextSlot:100,commitment:'confirmed'}));}
});
test('already-signed exact buyback is cryptographically verified and never authority-signed again before original transport',async()=>{
 const tx=transaction();tx.sign([key(1)]);const original=Buffer.from(tx.serialize());let signing=0,sends=0;
 const authority={publicKey:key(1).publicKey,remoteSign:async()=>{signing++;throw Error('A signed original must not be signed again.');}};
 const connection={isBlockhashValid:async()=>({value:true}),sendRawTransaction:async wire=>{sends++;assert(Buffer.from(wire).equals(original));return bs58.encode(tx.signatures[0]);},getSignatureStatuses:async()=>({value:[{confirmationStatus:'finalized',err:null}]})};
 await submitV3BuybackTransaction({connection,transaction:tx,authority});assert.equal(signing,0);assert.equal(sends,1);assert(Buffer.from(tx.serialize()).equals(original));
});

test('supplied lifetime performs one context-fenced validity read while legacy submission retains its standalone check',async()=>{
 for(const supplied of[false,true]){const tx=transaction();tx.sign([key(1)]);let valid=0,height=0,sends=0;
  const connection={isBlockhashValid:async(_hash,config)=>{valid++;if(supplied)assert.deepEqual(config,{commitment:'confirmed',minContextSlot:100});else assert.equal(config,'confirmed');return{context:{slot:101},value:true};},getBlockHeight:async()=>{height++;return 100;},sendRawTransaction:async()=>{sends++;return bs58.encode(tx.signatures[0]);},getSignatureStatuses:async()=>({value:[{confirmationStatus:'finalized',err:null}]})};
  await submitV3BuybackTransaction({connection,transaction:tx,authority:key(1),...(supplied?{lifetime:{blockhash:tx.message.recentBlockhash,lastValidBlockHeight:250,minContextSlot:100,commitment:'confirmed'}}:{})});assert.equal(valid,1);assert.equal(height,supplied?1:0);assert.equal(sends,1);
 }
});

test('supplied lifetime refuses invalid context, invalid hash and delayed expiry before any signing or physical send',async()=>{
 for(const invalid of['context','hash','expiry']){const tx=transaction();let signs=0,sends=0;const connection={isBlockhashValid:async()=>({context:{slot:invalid==='context'?99:101},value:invalid!=='hash'}),getBlockHeight:async()=>{await new Promise(resolve=>setImmediate(resolve));return invalid==='expiry'?245:100;},sendRawTransaction:async()=>{sends++;}};
  await assert.rejects(submitV3BuybackTransaction({connection,transaction:tx,authority:{publicKey:key(1).publicKey,remoteSign:async()=>{signs++;throw Error('Financial signing must remain unreachable.');}},lifetime:{blockhash:tx.message.recentBlockhash,lastValidBlockHeight:250,minContextSlot:100,commitment:'confirmed'}}));assert.equal(signs,0);assert.equal(sends,0);
 }
});
