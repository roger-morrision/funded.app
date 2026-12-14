import test from 'node:test';import assert from 'node:assert/strict';
import {mkdtemp,writeFile,rm} from 'node:fs/promises';import {tmpdir} from 'node:os';import {join} from 'node:path';
import {selectReceiptCandidates} from '../server/receipt-candidates.mjs';
import {createStore} from '../server/store.mjs';import {createReceiptsRepository} from '../server/postgres/receipts.mjs';
import {createReceiptEvidenceReader} from '../server/receipt-service.mjs';import {receiptFingerprint} from '../server/receipt-history.mjs';
import bs58 from 'bs58';
import {processLifecycle} from '../server/process-lifecycle.mjs';
import {ownProcessStore} from '../server/process-store-ownership.mjs';
const rows=Array.from({length:35},(_,i)=>({cluster:'devnet',status:'collected',signature:bs58.encode(new Uint8Array(64).fill(i+1)),mint:'So11111111111111111111111111111111111111112',router:'11111111111111111111111111111111',attribution:'mint-verified',onchainVerified:true,collectedLamports:i+1,recordedAt:new Date(1700000000000+i*1000).toISOString()}));
const state={collections:Object.fromEntries(rows.map((r,i)=>[String(i),r])),payouts:{}};
test('file and PostgreSQL stores support bounded full collection coverage while creator windows stay at twelve',async t=>{
 const dir=await mkdtemp(join(tmpdir(),'collection-coverage-'));t.after(()=>rm(dir,{recursive:true,force:true}));const file=join(dir,'state.json');await writeFile(file,JSON.stringify(state));
 const fileStore=createStore(file,'');assert.equal((await fileStore.readReceiptCandidates('devnet',{collectionLimit:1000})).collections.length,35);
 assert.equal(selectReceiptCandidates(state,'devnet',{creatorScoped:true,collectionLimit:1000}).collections.length,12);
 const client={release(){},async query(sql,args){if(sql.includes('receipt_counts'))return{rows:[{count:args[0]==='collections'?35:0}]};if(sql.includes('SELECT payload FROM state_entities'))return{rows:(args[0]==='collections'?rows:[]).slice(0,args[3]).map(payload=>({payload}))};return{rows:[]};}};
 const pg=createReceiptsRepository({pool:{connect:async()=>client},ensureReady:async()=>{}});
 assert.equal((await pg.readReceiptCandidates('devnet',{collectionLimit:1000})).collections.length,35);
 await assert.rejects(pg.readReceiptCandidates('devnet',{collectionLimit:1001}),/bound|limit/i);
});
test('finalized global evidence includes every cached collection with bounded storage pages and no RPC cold-start work',async()=>{
 let rpc=0;const store={readReceiptCandidates:async(cluster,options)=>selectReceiptCandidates(state,cluster,options),readReceiptProofs:async keys=>{assert(keys.length<=24,'storage page bound');return rows.filter(r=>keys.includes(receiptFingerprint('collections',r))).map(r=>({key:receiptFingerprint('collections',r),cluster:'devnet',commitment:'finalized',verifiedAt:new Date().toISOString(),proof:{signature:r.signature,mint:r.mint,collectedLamports:r.collectedLamports,slot:123}}));}};
 const read=createReceiptEvidenceReader({store,cluster:'devnet',commitment:'finalized',connectionFactory:()=>{rpc++;throw Error('RPC should not run');},officialGenesis:async()=>null});
 const result=await read();assert.equal(result.verifiedCollections.length,35);assert.equal(result.status,'onchain-indexed');assert.equal(rpc,0);
});
test('cold collection index answers without waiting for RPC and publishes bounded background proofs on completion',async()=>{
 let release;const gate=new Promise(resolve=>{release=resolve;}),proofs=new Map();let calls=0;
 const store={readReceiptCandidates:async(cluster,options)=>selectReceiptCandidates(state,cluster,options),readReceiptProofs:async keys=>{assert(keys.length<=24);return keys.flatMap(k=>proofs.has(k)?[proofs.get(k)]:[]);},writeReceiptProofs:async entries=>{assert(entries.length<=24);for(const e of entries)proofs.set(e.key,e);}};
 const read=createReceiptEvidenceReader({store,cluster:'devnet',commitment:'finalized',officialGenesis:async()=> 'genesis',connectionFactory:()=>({getGenesisHash:async()=> 'genesis',getTransaction:async signature=>{calls++;await gate;const r=rows.find(x=>x.signature===signature);return{slot:123,meta:{err:null,preBalances:[1000,0],postBalances:[1000,r.collectedLamports],fee:0},transaction:{signatures:[signature],message:{accountKeys:[r.mint,r.router]}}};}})});
 let seed;try{seed=await Promise.race([read(),new Promise(resolve=>setTimeout(()=>resolve('blocked'),100))]);assert.notEqual(seed,'blocked');assert.equal(seed.verifiedCollections.length,0);assert.equal((await read()).verifiedCollections.length,0);}finally{release();}
 let result;for(let n=0;n<100;n++){result=await read();if(result.verifiedCollections.length===35)break;await new Promise(resolve=>setTimeout(resolve,5));}
 assert.equal(result.status,'onchain-indexed');assert.equal(result.verifiedCollections.length,35);assert.equal(calls,35);assert.equal(seed.verifiedCollections.length,0,'seed snapshot must remain immutable');
});
test('long backfills do not suppress newer indexed seeds or overwrite changed collection identities',async()=>{
 let now=0,release;const gate=new Promise(resolve=>{release=resolve;});let selected=rows.slice(0,1),reads=0;
 const store={readReceiptCandidates:async()=>{reads++;return selectReceiptCandidates({collections:Object.fromEntries(selected.map((r,i)=>[i,r]))},'devnet',{collectionLimit:1000});},readReceiptProofs:async()=>[],writeReceiptProofs:async()=>{}};
 const read=createReceiptEvidenceReader({store,cluster:'devnet',commitment:'finalized',now:()=>now,officialGenesis:async()=> 'genesis',connectionFactory:()=>({getGenesisHash:async()=> 'genesis',getTransaction:async signature=>{await gate;return{slot:123,meta:{err:null,preBalances:[1000,0],postBalances:[1000,1],fee:0},transaction:{signatures:[signature],message:{accountKeys:[rows[0].mint,rows[0].router]}}};}})});
 await read();selected=[{...rows[0],collectedLamports:999},rows[1]];now=31000;
 try{assert.equal((await read()).coverage.recordedCollections,2);assert.equal(reads,2);}finally{release();}
 await new Promise(resolve=>setTimeout(resolve,20));const current=await read();assert.equal(current.coverage.recordedCollections,2);assert.equal(current.verifiedCollections.length,0);
});
test('a delayed same-candidate index seed cannot overwrite a completed fuller background result',async()=>{
 let now=0,releaseTransaction,releaseSeed,seedStarted,reads=0,calls=0;
 const transactionGate=new Promise(resolve=>{releaseTransaction=resolve;}),seedGate=new Promise(resolve=>{releaseSeed=resolve;}),started=new Promise(resolve=>{seedStarted=resolve;});
 const store={readReceiptCandidates:async()=>selectReceiptCandidates({collections:{one:rows[0]}},'devnet'),readReceiptProofs:async()=>{reads++;if(reads===3){seedStarted();await seedGate;}return[];},writeReceiptProofs:async()=>{}};
 const read=createReceiptEvidenceReader({store,cluster:'devnet',commitment:'finalized',now:()=>now,officialGenesis:async()=> 'genesis',connectionFactory:()=>({getGenesisHash:async()=> 'genesis',getTransaction:async signature=>{calls++;await transactionGate;return{slot:123,meta:{err:null,preBalances:[1000,0],postBalances:[1000,1],fee:0},transaction:{signatures:[signature],message:{accountKeys:[rows[0].mint,rows[0].router]}}};}})});
 await read();now=31000;const reseed=read();await started;releaseTransaction();await new Promise(resolve=>setTimeout(resolve,20));releaseSeed();
 assert.equal((await reseed).verifiedCollections.length,1);assert.equal(calls,1);
});

test('finalized evidence returns a seed and joins its subsequent proof publication before store close',{timeout:3000},async()=>{
 const transaction=Promise.withResolvers(),write=Promise.withResolvers(),writing=Promise.withResolvers();
 const record=rows[0],persisted=[];
 let closed=false;
 const store=ownProcessStore({
   readReceiptCandidates:async()=>selectReceiptCandidates({collections:{one:record}},'devnet'),
   readReceiptProofs:async()=>persisted,
   async writeReceiptProofs(entries){writing.resolve();await write.promise;assert.equal(closed,false);persisted.push(...entries);},
   async close(){closed=true;},
 });
 const read=createReceiptEvidenceReader({store,cluster:'devnet',commitment:'finalized',officialGenesis:async()=> 'genesis',
   connectionFactory:()=>({getGenesisHash:async()=> 'genesis',getTransaction:()=>transaction.promise})});
 const seed=await processLifecycle.runRoot({group:'http',name:'seed-request'},()=>read());
 assert.equal(seed.verifiedCollections.length,0);
 const retirement=processLifecycle.drain('http').then(()=>store.close());
 try{
   await new Promise(setImmediate);
   assert.equal(closed,false);
   transaction.resolve({slot:123,meta:{err:null,preBalances:[1000,0],postBalances:[1000,1],fee:0},
     transaction:{signatures:[record.signature],message:{accountKeys:[record.mint,record.router]}}});
   await writing.promise;
   assert.equal(closed,false);
 }finally{transaction.resolve(null);write.resolve();}
 await retirement;
 assert.equal(closed,true);
 assert.equal(persisted[0].proof.signature,record.signature);
});
