import test from 'node:test';
import assert from 'node:assert/strict';
import {createMainnetTradeLedger} from '../server/mainnet-trade-ledger.mjs';

const owner='11111111111111111111111111111111';
const mint='So11111111111111111111111111111111111111113';
const now=()=>200_000_000;
function fixture(){
  let state={};
  return {read:async()=>structuredClone(state),update:async fn=>{fn(state);},state:()=>state};
}
function transaction(slot=10){return {slot,blockTime:199999,meta:{err:null,preTokenBalances:[],postTokenBalances:[{owner, mint,uiTokenAmount:{amount:'1'}}]},transaction:{message:{accountKeys:[owner],instructions:[{program:'system',parsed:{type:'transfer',info:{source:owner,destination:owner,lamports:100}}}]}}};}
function ledger(store,connection,options={}){return createMainnetTradeLedger({store,rpcUrl:'unused',feeOwner:owner,now,connectionFactory:()=>connection,...options});}

test('failed and null transaction fetches survive restart and are retried before checkpoint',async()=>{
  const store=fixture();let ready=false;
  const connection={getSignaturesForAddress:async()=>[{signature:'a',blockTime:199999},{signature:'b',blockTime:199999}],getParsedTransaction:async signature=>{if(!ready){if(signature==='a')throw Error('temporary');return null;}return transaction();}};
  await ledger(store,connection).sync({maxAgeMs:0});
  assert.equal(store.state().mainnetTradeCursor.fee.newest??null,null);
  ready=true;await ledger(store,connection).sync({maxAgeMs:0});
  assert.deepEqual(Object.keys(store.state().mainnetTrades).sort(),['a','b']);
  assert.equal(store.state().mainnetTradeCursor.fee.newest,'a');
});

test('pagination resumes across restart until a backlog greater than 1000 is complete',async()=>{
  const store=fixture();const rows=Array.from({length:1201},(_,i)=>({signature:`s${i}`,blockTime:199999}));
  const connection={getSignaturesForAddress:async(_key,{before,limit})=>rows.slice(before?Number(before.slice(1))+1:0,(before?Number(before.slice(1))+1:0)+limit),getParsedTransaction:async()=>transaction()};
  for(let i=0;i<8;i++)await ledger(store,connection,{maxPagesPerSync:1}).sync({maxAgeMs:0});
  assert.equal(Object.keys(store.state().mainnetTrades).length,1201);
  assert.equal(store.state().mainnetTradeCursor.fee.newest,'s0');
});

test('a valid non-trade is classified once instead of repeatedly fetched',async()=>{
  const store=fixture();let calls=0;
  const connection={getSignaturesForAddress:async()=>[{signature:'nontrade',blockTime:199999}],getParsedTransaction:async()=>{calls++;return {...transaction(),meta:{err:null}};}};
  const feed=ledger(store,connection);await feed.sync({maxAgeMs:0});await feed.sync({maxAgeMs:0});
  assert.equal(calls,1);assert.equal(store.state().mainnetTradeCursor.fee.newest,'nontrade');
});
test('a persisted ledger cannot be reused for another network or fee owner',async()=>{
  const store=fixture();const connection={getSignaturesForAddress:async()=>[],getParsedTransaction:async()=>null};
  await ledger(store,connection).sync({maxAgeMs:0});
  const identity=store.state().mainnetTradeCursor.fee.identity;
  const other=ledger(store,connection,{cluster:'devnet'});await other.sync({maxAgeMs:0});
  assert.equal(store.state().mainnetTradeCursor.fee.identity,identity);assert.equal((await other.board()).stale,true);
});
test('an unavailable older signature does not prevent discovering newly arriving trades',async()=>{
  const store=fixture();let rows=[{signature:'unavailable',blockTime:199999}];
  const connection={getSignaturesForAddress:async()=>rows,getParsedTransaction:async signature=>signature==='unavailable'?null:transaction()};
  const feed=ledger(store,connection);await feed.sync({maxAgeMs:0});
  rows=[{signature:'new-trade',blockTime:199999},...rows];await feed.sync({maxAgeMs:0});
  assert.ok(store.state().mainnetTrades['new-trade']);assert.ok(store.state().mainnetTradeCursor.fee.pending.unavailable);
  assert.equal(store.state().mainnetTradeCursor.fee.newest??null,null);
});
test('incomplete transaction metadata stays pending and a known signature time repairs a missing block time',async()=>{
  const store=fixture();let complete=false;
  const connection={getSignaturesForAddress:async()=>[{signature:'a',blockTime:199999}],getParsedTransaction:async()=>({...transaction(),blockTime:null,meta:complete?transaction().meta:null})};
  const feed=ledger(store,connection);await feed.sync({maxAgeMs:0});
  assert.ok(store.state().mainnetTradeCursor.fee.pending.a);
  complete=true;await feed.sync({maxAgeMs:0});
  assert.equal(store.state().mainnetTrades.a.blockTime,199999);
});
