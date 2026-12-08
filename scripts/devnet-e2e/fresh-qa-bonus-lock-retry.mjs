import assert from 'node:assert/strict';
import {resolve} from 'node:path';
import {setTimeout as delay} from 'node:timers/promises';

// CLI-only acquisition patience. Never replay a mutator, an uncertain commit,
// a durability/aggregate error or any failure outside the exact lock open.
// This neither deletes a lock nor changes the production store's ownership.
export function createQaBonusLockRetryStore(store,{path,maxWaitMs=30000,retryMs=100,now=Date.now,sleep=delay}={}){
 assert(typeof store?.transaction==='function'&&typeof path==='string'&&path.length>0);
 assert(Number.isSafeInteger(maxWaitMs)&&maxWaitMs>0&&maxWaitMs<=30000
  &&Number.isSafeInteger(retryMs)&&retryMs>0&&retryMs<=1000,'Bounded QA lock wait required.');
 const lockPath=resolve(path)+'.lock';
 return{...store,transaction:async mutator=>{
  assert.equal(typeof mutator,'function');const deadline=now()+maxWaitMs;let last;
  for(;;){
   if(now()>=deadline)throw last||Error('QA ledger acquisition deadline elapsed before mutator entry.');
   let entered=false;
   try{return await store.transaction((...args)=>{
    entered=true;
    // An underlying acquisition can outlive the wait budget. It must not
    // invoke financial work late, and its rejection must never be replayed.
    if(now()>=deadline)throw Error('QA ledger acquisition deadline elapsed before mutator entry.');
    return mutator(...args);
   });}catch(error){
    if(entered||error instanceof AggregateError||error?.name==='AggregateError'||Array.isArray(error?.errors)
     ||error?.code!=='EEXIST'||error?.syscall!=='open'||typeof error.path!=='string'||resolve(error.path)!==lockPath||now()>=deadline)throw error;
    last=error;await sleep(Math.min(retryMs,Math.max(0,deadline-now())));
   }
  }
 }};
}
