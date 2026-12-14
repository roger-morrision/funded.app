import test from 'node:test';import assert from 'node:assert/strict';
import {Keypair,SystemProgram,Transaction} from '@solana/web3.js';import bs58 from 'bs58';
import {createChain} from '../scripts/devnet-e2e/chain.mjs';
test('delayed fresh blockhash beyond quote or lease expiry refuses every financial signature and transport',async()=>{
 for(const expires of ['quote','lease']){
  const payer=Keypair.fromSeed(new Uint8Array(32).fill(1)),blockhash=Keypair.fromSeed(new Uint8Array(32).fill(2)).publicKey.toBase58();
  let now=0,financialSigns=0,sends=0,persisted=0,hookCalls=0;
  const signer={publicKey:payer.publicKey,get secretKey(){financialSigns++;return payer.secretKey;}};
  const connection={getLatestBlockhash:async()=>{await Promise.resolve();now=100;return{blockhash,lastValidBlockHeight:50};},
   sendRawTransaction:async wire=>{sends++;return bs58.encode(Transaction.from(wire).signature);},confirmTransaction:async()=>({value:{err:null}}),
   getSignatureStatus:async()=>({value:{confirmationStatus:'finalized',err:null}})};
  const chain=createChain(connection,{persistSigned:async()=>{persisted++;},beforeSign:async()=>{hookCalls++;assert(now<(expires==='quote'?50:200),'Quote expired before financial signing.');assert(now<(expires==='lease'?50:200),'Lease expired before financial signing.');}});
  await assert.rejects(chain.sendFinalized([SystemProgram.transfer({fromPubkey:payer.publicKey,toPubkey:Keypair.generate().publicKey,lamports:1})],[signer]),/expired before financial signing/);
  assert.deepEqual({financialSigns,sends,persisted,hookCalls},{financialSigns:0,sends:0,persisted:0,hookCalls:1});
 }
});
test('final signing hook preserves default chain callers and exact wire journal-before-transport ordering',async()=>{
 const payer=Keypair.fromSeed(new Uint8Array(32).fill(3)),events=[],blockhash=Keypair.fromSeed(new Uint8Array(32).fill(4)).publicKey.toBase58();let saved;
 const connection={getLatestBlockhash:async()=>{events.push('blockhash');return{blockhash,lastValidBlockHeight:50};},
  sendRawTransaction:async wire=>{events.push('send');assert.equal(Buffer.from(wire).toString('base64'),saved.transactionBase64);return bs58.encode(Transaction.from(wire).signature);},
  confirmTransaction:async()=>({value:{err:null}}),getSignatureStatus:async()=>({value:{confirmationStatus:'finalized',err:null}})};
 for(const guarded of [false,true]){events.length=0;const chain=createChain(connection,{persistSigned:async row=>{events.push('journal');saved=row;},...(guarded?{beforeSign:async({transaction})=>{assert.equal(transaction.signature,null);events.push('guard');}}:{})});
  await chain.sendFinalized([SystemProgram.transfer({fromPubkey:payer.publicKey,toPubkey:Keypair.generate().publicKey,lamports:1})],[payer]);
  assert.deepEqual(events,guarded?['blockhash','guard','journal','send']:['blockhash','journal','send']);
 }
});
