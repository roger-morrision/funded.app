import test from 'node:test';
import assert from 'node:assert/strict';
import {createTokenChatRoutes} from '../server/routes/token-chat.mjs';
import {createCalloutFeed} from '../server/routes/callouts.mjs';
import {createStore} from '../server/store.mjs';
import {mkdtemp,rm} from 'node:fs/promises';
import {tmpdir} from 'node:os';
import {join} from 'node:path';

const mint='So11111111111111111111111111111111111111112',author='11111111111111111111111111111111';
const sig=n=>String(n).repeat(88);
function fixture({verified=true,entryCap=true,externalStore=null}={}) {
 const messages=[],calls=[];let payload,response;
 const store=externalStore||{readCoinChat:async()=>messages,readCallouts:async()=>calls,chargeRpcRate:async()=>true,
  updateCoinChat:async(_,update)=>update(messages),updateCallouts:async update=>update(calls)};
 const handle=createTokenChatRoutes({store,body:async()=>payload,walletKey:value=>value,
  referralSession:async()=>({wallet:author}),respond:(_,status,data)=>{response={status,data};},
  readHolderShare:async()=>1,readMarketCaps:async()=>({[mint]:{marketCapSol:999}}),
  readPurchase:async({signature})=>verified?{signature,solLamports:String(Number(signature[0])*100000000),
   marketCapSol:entryCap?Number(signature[0])*100:null,blockTime:Math.floor(Date.now()/1000),slot:123}:null});
 return {messages,calls,store,post:async(n,id=n)=>{
  // Simulate purchases more than the chat anti-spam interval apart.
  for(const message of messages)message.createdAt=new Date(Date.now()-11000).toISOString();
  payload={author,text:'Just bought $TEST10.',purchaseSignature:sig(n),requestId:`00000000-0000-4000-8000-${String(id).padStart(12,'0')}`};
  await handle({method:'POST',headers:{host:'localhost:5173',origin:'http://localhost:5173','x-token-chat-session':'wallet'}},{},new URL(`http://localhost/api/tokens/${mint}/chat`));
  return response;
 }};
}
test('three purchases with the same text record separate immutable purchase snapshots; receipt retry is idempotent',async()=>{
 const f=fixture();
 for(const n of [1,2,3]){
  const result=await f.post(n);assert.equal(result.status,201);
  assert.equal(result.data.message.callout.purchase.signature,sig(n));
  assert.equal(result.data.message.callout.marketCapSol,n*100);
 }
 assert.equal(f.messages.length,3);assert.equal(f.calls.length,3);
 const retry=await f.post(2,9);assert.equal(retry.status,200);assert.equal(retry.data.alreadyPosted,true);
 assert.equal(f.messages.length,3);
 const feed=await createCalloutFeed({store:f.store,readMarketCaps:async()=>({[mint]:{marketCapSol:500}})})();
 assert.deepEqual(feed.callouts.map(row=>row.purchase.solLamports),['300000000','200000000','100000000']);
 assert.deepEqual(feed.callouts.map(row=>row.calledMarketCapSol),[300,200,100]);
});
test('receipt identity survives chat/feed pruning and store reload',async()=>{
 const dir=await mkdtemp(join(tmpdir(),'funded-call-'));
 try{
  const file=join(dir,'store.json'),store=createStore(file,'');
  const f=fixture({externalStore:store});assert.equal((await f.post(1)).status,201);
  await store.updateCoinChat(mint,messages=>{messages.push(...Array.from({length:100},(_,n)=>({id:`other_${n}`,author:'other',status:'visible'})));});
  await store.updateCallouts(calls=>{calls.length=0;});
  const reloaded=fixture({externalStore:createStore(file,'')});
  assert.equal((await reloaded.post(1)).status,409);
  assert.equal((await store.readCoinChat(mint,100)).length,100);
 }finally{await rm(dir,{recursive:true,force:true});}
});
test('a purchase claim without server proof cannot become a call',async()=>{
 const f=fixture({verified:false}),result=await f.post(1);
 assert.equal(result.status,503);assert.equal(f.messages.length,0);assert.equal(f.calls.length,0);
});
test('retry repairs a feed write that failed after the chat message was saved',async()=>{
 const f=fixture(),write=f.store.updateCallouts;let failed=false;
 f.store.updateCallouts=async update=>{if(!failed){failed=true;throw Error('temporary storage failure');}return write(update);};
 await assert.rejects(f.post(1),/temporary storage failure/);
 assert.equal(f.messages.length,1);assert.equal(f.calls.length,0);
 assert.equal((await f.post(1)).status,200);assert.equal(f.calls.length,1);
 assert.equal(f.calls[0].createdAt,f.messages[0].createdAt);
});
test('a verified buy without historical entry reserves never borrows the current MC for performance',async()=>{
 const f=fixture({entryCap:false}),result=await f.post(1);
 assert.equal(result.status,201);assert.equal(result.data.message.callout.marketCapSol,null);
 const feed=await createCalloutFeed({store:f.store,readMarketCaps:async()=>({[mint]:{marketCapSol:500}})})();
 assert.equal(feed.callouts[0].multiple,null);assert.equal(feed.callouts[0].peakMultiple,null);
 assert.equal(feed.callouts[0].purchase.solLamports,'100000000');
});
