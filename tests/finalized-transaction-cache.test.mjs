import test from 'node:test';import assert from 'node:assert/strict';
import {withFinalizedTransactionCache} from '../server/finalized-transaction-cache.mjs';
const tx=signature=>({slot:10,meta:{err:null},transaction:{signatures:[signature]}});
test('a run shares immutable finalized transactions but never caches mutable reads or other commitments',async()=>{
 let reads=0,balances=0;const raw={getTransaction:async signature=>{reads++;return tx(signature);},getBalance(){assert.equal(this,raw);return ++balances;}};
 const c=withFinalizedTransactionCache(raw);const options={commitment:'finalized',maxSupportedTransactionVersion:1};
 const [a,b]=await Promise.all([c.getTransaction('s',options),c.getTransaction('s',options)]);assert.equal(reads,1);assert.deepEqual(a,b);
 await c.getTransaction('s',{commitment:'confirmed'});await c.getTransaction('s',{commitment:'confirmed'});assert.equal(reads,3);
 assert.equal(c.getBalance(),1);assert.equal(c.getBalance(),2);
});
test('null, rejected and mismatched transactions are retried instead of retained as evidence',async()=>{
 for(const fail of [()=>null,()=>{throw Error('offline');},()=>tx('wrong')]){
  let reads=0;const c=withFinalizedTransactionCache({getTransaction:async signature=>++reads===1?fail():tx(signature)});
  await c.getTransaction('s',{commitment:'finalized'}).catch(()=>{});
  assert.equal((await c.getTransaction('s',{commitment:'finalized'})).transaction.signatures[0],'s');assert.equal(reads,2);
 }
});
test('the cache has a bounded run-local capacity',async()=>{
 let reads=0;const c=withFinalizedTransactionCache({getTransaction:async signature=>{reads++;return tx(signature);}},{maxEntries:2});
 for(const signature of ['a','b','c','a'])await c.getTransaction(signature,{commitment:'finalized'});assert.equal(reads,4);
});
