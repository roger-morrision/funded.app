import test from 'node:test';
import assert from 'node:assert/strict';
import {Connection,PublicKey,SystemProgram,TransactionMessage} from '@solana/web3.js';
import {finalizedMessageFee} from '../server/finalized-message-fee.mjs';

// No keys or RPC. Exercise the installed SDK down to its JSON transport boundary.
const payer=new PublicKey(new Uint8Array(32).fill(1));
const transaction=new TransactionMessage({
 payerKey:payer,recentBlockhash:String(PublicKey.default),
 instructions:[SystemProgram.transfer({fromPubkey:payer,toPubkey:PublicKey.default,lamports:1})]
});
function offline(result){
 const calls=[];
 const connection=new Connection('https://offline.invalid',{commitment:'confirmed',fetch:async(url,init)=>{
  const request=JSON.parse(init.body);
  calls.push(request);
  return new Response(JSON.stringify({jsonrpc:'2.0',id:request.id,result}));
 }});
 return{connection,calls};
}

test('finalized fees serialize exact legacy and v0 messages with a flat SDK commitment',async()=>{
 const {connection,calls}=offline({context:{slot:91},value:5000});
 const messages=[transaction.compileToLegacyMessage(),transaction.compileToV0Message()];
 for(const message of messages){
  const result=await finalizedMessageFee(connection,message,91);
  assert.deepEqual(result,{context:{slot:91},value:5000});
 }
 assert.equal(calls.length,2);
 for(const [n,request] of calls.entries()){
  assert.equal(request.method,'getFeeForMessage');
  assert.deepEqual(request.params,[Buffer.from(messages[n].serialize()).toString('base64'),{commitment:'finalized'}]);
 }
});

test('finalized fees reject stale slots and unavailable fees returned through the installed SDK',async()=>{
 for(const reply of [{context:{slot:90},value:5000},{context:{slot:91},value:null}]){
  const {connection,calls}=offline(reply);
  await assert.rejects(finalizedMessageFee(connection,transaction.compileToV0Message(),91),/finalized message fee/i);
  assert.equal(calls.length,1);
 }
});

test('finalized fees enforce safe integer slots and positive integer lamports without rewriting evidence',async()=>{
 const message=transaction.compileToLegacyMessage(),ok={context:{slot:94,apiVersion:'fixture'},value:1};
 let reply=ok,reads=0;
 const connection={async getFeeForMessage(actual,commitment){
  reads++;assert.equal(actual,message);assert.equal(commitment,'finalized');return reply;
 }};
 for(const invalid of [undefined,null,NaN,Infinity,-1,90.1,'90',Number.MAX_SAFE_INTEGER+1]){
  await assert.rejects(finalizedMessageFee(connection,message,invalid),/minimum slot/i);
 }
 assert.equal(reads,0);
 assert.equal(await finalizedMessageFee(connection,message,91),ok);
 for(const invalid of [undefined,null,NaN,Infinity,-1,90.1,'100',Number.MAX_SAFE_INTEGER+1]){
  reply={context:{slot:invalid},value:1};await assert.rejects(finalizedMessageFee(connection,message,0),/finalized message fee/i);
  reply={context:{slot:94},value:invalid};await assert.rejects(finalizedMessageFee(connection,message,0),/finalized message fee/i);
 }
 for(reply of [null,{}, {value:1},{context:{slot:94},value:0}]){
  await assert.rejects(finalizedMessageFee(connection,message,91),/finalized message fee/i);
 }
});

test('finalized fee errors propagate without a fallback quote or retry',async()=>{
 const failure=Error('Offline fee read unavailable');
 let calls=0;
 const connection={async getFeeForMessage(){calls++;throw failure;}};
 await assert.rejects(finalizedMessageFee(connection,transaction.compileToV0Message(),91),error=>error===failure);
 assert.equal(calls,1);
});
