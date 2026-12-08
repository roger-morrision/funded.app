import test from 'node:test';
import assert from 'node:assert/strict';
import {createWalletHoldingsRoute} from '../server/routes/wallet-holdings.mjs';
import {createWalletTradeConnection} from '../server/wallet-trade-connection.mjs';
import {readWalletTradeHistory} from '../server/wallet-trades.mjs';
const wallet='So11111111111111111111111111111111111111112',genesis='EtWTRABZaYq6iMfeYKouRu166VU2xqa1wcaWoxPkrZBG';
const rpc=(id,result)=>new Response(JSON.stringify({jsonrpc:'2.0',id,result}),{status:200});
test('wallet history recovers once from a transient RPC response while retaining network verification',async()=>{
 const calls=[],failures=[];
 const connection=createWalletTradeConnection('http://localhost:8899',{wait:async()=>{},onFailure:x=>failures.push(x),fetchImpl:async(_url,init)=>{
  const r=JSON.parse(init.body);calls.push(r.method);
  if(calls.length===1)return new Response('temporarily unavailable',{status:503});
  return rpc(r.id,r.method==='getGenesisHash'?genesis:[]);
 }});
 const result=await readWalletTradeHistory({connection,wallet,cluster:'devnet'});
 assert.equal(result.coverage,'complete');assert.deepEqual(calls,['getGenesisHash','getGenesisHash','getSignaturesForAddress']);assert.equal(failures.length,1);
});
test('wallet history retries a temporary JSON-RPC queue failure but never invalid parameters or writes',async()=>{
 let count=0;const connection=createWalletTradeConnection('http://localhost:8899',{wait:async()=>{},fetchImpl:async(_url,init)=>{const r=JSON.parse(init.body);count++;return count===1?new Response(JSON.stringify({jsonrpc:'2.0',id:r.id,error:{code:-32005,message:'RPC gateway queue deadline or capacity reached.'}})):rpc(r.id,genesis);}});
 assert.equal(await connection.getGenesisHash(),genesis);assert.equal(count,2);
 count=0;const invalid=createWalletTradeConnection('http://localhost:8899',{wait:async()=>{},fetchImpl:async(_url,init)=>{const r=JSON.parse(init.body);count++;return new Response(JSON.stringify({jsonrpc:'2.0',id:r.id,error:{code:-32602,message:'Invalid parameters'}}));}});
 await assert.rejects(invalid.getGenesisHash(),/Invalid parameters/);assert.equal(count,1);
 await assert.rejects(invalid.sendRawTransaction(Buffer.alloc(10)),/read-only/i);assert.equal(count,1);
});
test('wallet history bounds failures, records safe metadata and fails closed on wrong genesis',async()=>{
 let count=0;const failures=[];
 const connection=createWalletTradeConnection('http://localhost:8899',{wait:async()=>{},onFailure:x=>failures.push(x),fetchImpl:async()=>{count++;throw new TypeError('fetch failed https://private.example/key');}});
 await assert.rejects(connection.getGenesisHash());assert.equal(count,2);assert.equal(failures.length,2);assert(!JSON.stringify(failures).includes('private.example'));
 count=0;const wrong=createWalletTradeConnection('http://localhost:8899',{fetchImpl:async(_url,init)=>{count++;return rpc(JSON.parse(init.body).id,'wrong-genesis');}});
 await assert.rejects(readWalletTradeHistory({connection:wrong,wallet,cluster:'devnet'}),/does not match/);assert.equal(count,1);
});
test('a failed token-program read cannot become an empty successful wallet balance',async()=>{
 const replies=[];const handler=createWalletHoldingsRoute({connection:()=>({getBalance:async()=>123,getParsedTokenAccountsByOwner:async()=>{throw Error('RPC unavailable');}}),free:{dexTokens:async()=>new Map(),jupPrices:async()=>new Map()},respond:(_res,status,body)=>replies.push({status,body})});
 await handler({method:'GET'},{},new URL(`https://fixture.invalid/api/wallets/${wallet}/holdings`));
 assert.equal(replies[0].status,503);assert.equal(replies[0].body.accounts,undefined);
});
test('coalesced failed wallet holdings requests each receive a controlled unavailable response',async()=>{
 let reject;const replies=[];const pending=new Promise((_resolve,rejectFn)=>{reject=rejectFn;});
 const handler=createWalletHoldingsRoute({connection:()=>({getBalance:()=>pending,getParsedTokenAccountsByOwner:async()=>({value:[]})}),free:{},respond:(_res,status)=>replies.push(status)});
 const request=()=>handler({method:'GET'},{},new URL(`https://fixture.invalid/api/wallets/${wallet}/holdings`));
 const a=request(),b=request();reject(Error('unavailable'));await Promise.all([a,b]);assert.deepEqual(replies,[503,503]);
});
