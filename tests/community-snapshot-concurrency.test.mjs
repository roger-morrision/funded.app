import test from 'node:test';import assert from 'node:assert/strict';import {setImmediate as turn} from 'node:timers/promises';import {readFile,readdir} from 'node:fs/promises';import {join} from 'node:path';import {Keypair} from '@solana/web3.js';
import {communityArchiveFixture} from './readiness/community-archive-fixture.mjs';
const deferred=()=>{let resolve,reject;const promise=new Promise((yes,no)=>{resolve=yes;reject=no;});return{promise,resolve,reject};};
async function fixture(t){
 const f=await communityArchiveFixture(t),slots=Array.from({length:8},(_,i)=>1001+i),blocks=new Map(f.blocks),gates=new Map(slots.map(slot=>[slot,deferred()])),started=[],first=deferred();let active=0,maximum=0;
 for(let slot=1003;slot<=1008;slot++)blocks.set(slot,{parentSlot:slot-1,blockhash:String(Keypair.fromSeed(Buffer.alloc(32,slot-969)).publicKey),previousBlockhash:blocks.get(slot-1).blockhash,transactions:[]});
 f.connection.getSlot=async()=>1008;f.connection.getTokenLargestAccounts=async()=>({context:{slot:1008},value:f.addresses.map(address=>({address}))});
 f.connection.getMultipleAccountsInfoAndContext=async()=>({context:{slot:1008},value:[f.mintInfo,...f.tokenInfos]});f.connection.getSignatureStatuses=async()=>({context:{slot:1008},value:[{slot:1000,err:null,confirmationStatus:'finalized',confirmations:null}]});
 f.connection.getBlocks=async(first,last,commitment)=>{assert.deepEqual([first,last,commitment],[1001,1008,'finalized']);return slots;};
 f.connection.getParsedBlock=async(slot,options)=>{assert.deepEqual(options,{commitment:'finalized',transactionDetails:'full',rewards:false,maxSupportedTransactionVersion:1});started.push(slot);first.resolve();active++;maximum=Math.max(maximum,active);try{return await gates.get(slot).promise;}finally{active--;}};
 return{...f,slots,blocks,gates,started,first,get active(){return active;},get maximum(){return maximum;},release:slot=>gates.get(slot).resolve(blocks.get(slot)),drain:()=>{for(const slot of slots)gates.get(slot).resolve(blocks.get(slot));}};
}
const flush=async()=>{for(let i=0;i<10;i++)await turn();};
const firstRead=async(f,job)=>{await Promise.race([f.first.promise,job.then(()=>assert.fail('Capture completed before requesting its replay history'))]);await flush();};
test('the actual snapshot fetches at most four finalized blocks concurrently and archives exact slot order despite out-of-order responses',async t=>{
 const f=await fixture(t),job=f.service().prepare(f.input);let record;
 try{
  await firstRead(f,job);assert.deepEqual([...f.started],[1001,1002,1003,1004]);assert.equal(f.active,4);
  for(const [slot,next] of [[1004,1005],[1002,1006],[1006,1007],[1001,1008]]){f.release(slot);await flush();assert.equal(f.started.at(-1),next);assert.equal(f.active,4);}
  for(const slot of [1008,1005,1007,1003])f.release(slot);record=await job;
 }finally{f.drain();await Promise.allSettled([job]);}
 assert.equal(f.maximum,4);assert.equal(f.active,0);assert.deepEqual(f.started,f.slots);assert.equal(record.snapshot.slot,1000);assert.equal(record.snapshot.baseSlot,1008);assert.equal(record.snapshot.replayedBlocks,8);assert.deepEqual(record.snapshot.accounts.map(r=>r.balance).sort(),['10','90']);
 const payload=JSON.parse(await readFile(join(f.directory,record.snapshotEvidence.sha256+'.json'),'utf8'));assert.deepEqual(payload.evidence.blocks.map(([slot])=>slot),f.slots);assert.deepEqual(payload.evidence.blockSlots,f.slots);
 assert.equal(record.snapshot.blockTime,f.transaction.blockTime);assert.equal(record.manifest.expiresAt,record.snapshot.blockTime+record.manifest.claimWindowSeconds);assert.deepEqual(await f.reopen().prepared(f.launch),record);
});
test('a missing or errored finalized block drains every started read and publishes no snapshot or substitute',async t=>{
 for(const failure of ['missing','error']){
  const f=await fixture(t);let settled=false;const job=f.service().prepare(f.input).then(value=>({value}),error=>({error})).finally(()=>{settled=true;});
  try{
   await firstRead(f,job);assert.deepEqual([...f.started],[1001,1002,1003,1004]);
   if(failure==='missing')f.gates.get(1002).resolve(null);else f.gates.get(1002).reject(Error('Offline finalized block transport failure'));
   await flush();assert.equal(settled,false,'The in-flight preparation guard must own every started read until it drains');assert.deepEqual(f.started,[1001,1002,1003,1004]);
   for(const slot of [1004,1001,1003])f.release(slot);const outcome=await job;assert.match(outcome.error.message,failure==='missing'?/Finalized block 1002 is unavailable/:/Offline finalized block transport failure/);assert.equal(f.active,0);assert.equal((await f.store.read()).communityDrops?.[String(f.launch)],undefined);assert.deepEqual(await readdir(f.directory).catch(e=>e.code==='ENOENT'?[]:Promise.reject(e)),[]);
  }finally{f.drain();await job;}
 }
});
test('invalid produced slot identities fail before requesting any block instead of sorting filtering or substituting history',async t=>{
 for(const slots of [[1001,1001,1008],[1002,1001,1008],[1000,1008],[1001,1009],[1001,1002],[],[1001,undefined,1008]]){
  const f=await fixture(t);f.connection.getBlocks=async()=>slots;await assert.rejects(f.service().prepare(f.input),/block slot list is invalid|holder base slot is missing/);assert.deepEqual(f.started,[]);assert.equal((await f.store.read()).communityDrops?.[String(f.launch)],undefined);
 }
});
test('out-of-order completion cannot hide a broken finalized parent chain or a missing requested produced slot',async t=>{
 for(const change of [f=>{f.blocks.get(1004).parentSlot=1002;},f=>{f.connection.getBlocks=async()=>[1001,1002,1004,1005,1006,1007,1008];}]){
  const f=await fixture(t);change(f);const job=f.service().prepare(f.input);f.drain();await assert.rejects(job,/does not link to slot/);assert.equal((await f.store.read()).communityDrops?.[String(f.launch)],undefined);
 }
});
