import test from 'node:test';
import assert from 'node:assert/strict';
import {captureExactCommunitySnapshot} from '../server/community-snapshot.mjs';
import {communityArchiveFixture} from './readiness/community-archive-fixture.mjs';

const nextTurn=()=>new Promise(resolve=>setImmediate(resolve));
const capture=(f,extra={})=>captureExactCommunitySnapshot({connection:f.connection,mint:f.eligibility,
  launchMint:f.launch,migrationSignature:f.migrationSignature,...extra});

test('atomic holder bank capture completes while migration receipt is still pending',async t=>{
  const f=await communityArchiveFixture(t);let release,bankReads=0,published=0;
  const gate=new Promise(resolve=>{release=resolve;});
  const original=f.connection.getMultipleAccountsInfoAndContext;
  f.connection.getMultipleAccountsInfoAndContext=async(...args)=>{bankReads++;return original(...args);};
  f.connection.getTransaction=async()=>{await gate;return f.transaction;};
  const pending=capture(f,{onEvidence:()=>{published++;}});
  await nextTurn();const earlyBankReads=bankReads;assert.equal(published,0);release();
  const snapshot=await pending;
  assert.equal(earlyBankReads,1,'the atomic bank must not advance behind migration/readiness RPCs');
  assert.equal(snapshot.baseSlot,1002);assert.equal(snapshot.replayedBlocks,2);
  assert.deepEqual(snapshot.accounts.map(row=>row.balance).sort(),['10','90']);assert.equal(published,1);
});

test('prefetched bank never permits an invalid migration to publish evidence',async t=>{
  const f=await communityArchiveFixture(t);let bankReads=0,published=0;
  const original=f.connection.getMultipleAccountsInfoAndContext;
  f.connection.getMultipleAccountsInfoAndContext=async(...args)=>{bankReads++;return original(...args);};
  f.connection.getTransaction=async()=>{await nextTurn();return{...f.transaction,meta:{err:{InstructionError:[0,1]}}};};
  await assert.rejects(capture(f,{onEvidence:()=>{published++;}}),/successful migration receipt/);
  assert.equal(bankReads,1);assert.equal(published,0);
});

test('invalid migration remains in flight until failed bank prefetch settles and preserves original error',async t=>{
  const f=await communityArchiveFixture(t);let rejectBank,largestReads=0,settled=false;
  const gate=new Promise((_,reject)=>{rejectBank=reject;});
  f.connection.getTokenLargestAccounts=async()=>{largestReads++;await gate;};
  f.connection.getAccountInfo=async()=>{throw Error('bank fallback unavailable');};
  f.connection.getTransaction=async()=>null;
  const pending=capture(f).then(value=>{settled=true;return value;},error=>{settled=true;throw error;});
  const rejected=assert.rejects(pending,/successful migration receipt/);
  await nextTurn();const settledBeforeBank=settled;
  rejectBank(Error('bank unavailable'));await rejected;await nextTurn();
  assert.equal(settledBeforeBank,false,'public prepare must retain its in-flight guard until every speculative read settles');
  assert.equal(largestReads,1,'prefetch began even though migration failed');
});

test('repeated public prepare for an invalid migration shares one bank job until it drains',async t=>{
  const f=await communityArchiveFixture(t);let rejectBank,bankJobs=0;
  const gate=new Promise((_,reject)=>{rejectBank=reject;});
  f.connection.getTokenLargestAccounts=async()=>{bankJobs++;await gate;};
  f.connection.getProgramAccounts=async()=>{throw Error('bank fallback unavailable');};
  f.connection.getTransaction=async()=>null;
  const service=f.service({store:{read:async()=>({}),transaction:async()=>assert.fail('Invalid migration cannot publish')},
    programEvidence:async()=>({account:{executable:true},sha256:'11'.repeat(32)})});
  const first=assert.rejects(service.prepare(f.input),/successful migration receipt/);
  await nextTurn();
  const second=assert.rejects(service.prepare(f.input),/successful migration receipt/);
  await nextTurn();const jobsBeforeRelease=bankJobs;
  rejectBank(Error('bank unavailable'));await Promise.all([first,second]);
  assert.equal(jobsBeforeRelease,1);assert.equal(bankJobs,1);
  assert.equal((await f.store.read()).communityDrops?.[String(f.launch)],undefined);
});

test('a prefetched bank before migration cannot be forward-replayed or published',async t=>{
  const f=await communityArchiveFixture(t);let published=0;
  const original=f.connection.getMultipleAccountsInfoAndContext;
  f.connection.getMultipleAccountsInfoAndContext=async(...args)=>({...await original(...args),context:{slot:999}});
  await assert.rejects(capture(f,{onEvidence:()=>{published++;}}),/archival exact-slot snapshot/);
  assert.equal(published,0);
});

test('invalid capture arguments start no bank or migration reads',async t=>{
  const f=await communityArchiveFixture(t);let reads=0;
  for(const name of Object.keys(f.connection))f.connection[name]=async()=>{reads++;throw Error('Unexpected read');};
  for(const extra of [{mint:'invalid'},{launchMint:'invalid'},{migrationSignature:''},{maxReplaySlots:0},{maxReplaySlots:NaN}]){
    await assert.rejects(capture(f,extra));
  }
  assert.equal(reads,0);
});

test('valid early bank cannot bypass canonical migrated pool ownership',async t=>{
  const f=await communityArchiveFixture(t);let published=0;
  f.connection.getAccountInfo=async()=>({owner:f.program});
  await assert.rejects(capture(f,{onEvidence:()=>{published++;}}),/pool is unavailable or has the wrong owner/);
  assert.equal(published,0);
});
