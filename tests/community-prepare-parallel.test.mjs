import test from 'node:test';
import assert from 'node:assert/strict';
import {PublicKey} from '@solana/web3.js';
import {TOKEN_2022_PROGRAM_ID} from '@solana/spl-token';
import bs58 from 'bs58';
import {createCommunityClaimService} from '../server/community-claim-service.mjs';

const key=n=>new PublicKey(new Uint8Array(32).fill(n));
function fixture(reserveReader,options={}){
  const mint=key(1),authority=key(2),eligible=key(3),program=key(4),holder=key(5);
  const state={communityDrops:{}},data=Buffer.alloc(82);data[44]=6;
  let captured=0,writes=0;const events=[];
  const snapshot={finalized:true,coverage:'finalized-exact-slot-v1',slot:10,blockTime:100,mint:String(eligible),supplyBaseUnits:'1',accounts:[{wallet:String(holder),balance:'1'}]};
  const service=createCommunityClaimService({connection:{getGenesisHash:async()=>'EtWTRABZaYq6iMfeYKouRu166VU2xqa1wcaWoxPkrZBG',
    getAccountInfo:async k=>{events.push('readiness');return k.equals(mint)?{owner:TOKEN_2022_PROGRAM_ID,data}:null;}},
    store:{read:async()=>state,transaction:async change=>{writes++;return change(state);}},
    programId:program,authority,eligibilityMint:eligible,expectedCommunityProgramDataSha256:'a'.repeat(64),reserveReader,
    captureSnapshot:async input=>{events.push('capture');captured++;await input.onEvidence?.({raw:true},snapshot);return snapshot;},...options});
  return{run:()=>service.prepare({mint:String(mint),creator:String(holder),reservedTokens:1,fundingSignature:'funding',migrationSignature:bs58.encode(new Uint8Array(64).fill(1))}),
    captured:()=>captured,writes:()=>writes,state,events};
}
test('exact migration capture starts while independent reserve readiness is pending',async()=>{
  let ready;const gate=new Promise(resolve=>{ready=resolve;});
  const f=fixture(()=>gate),pending=f.run();
  await new Promise(resolve=>setImmediate(resolve));
  const started=f.captured();
  assert.equal(f.writes(),0);
  ready({status:'funded',verified:true});
  const record=await pending;
  assert.equal(started,1,'capture must not wait behind reserve verification');
  assert.equal(f.events[0],'capture','capture queues its first read ahead of unrelated readiness reads');
  assert.equal(record.snapshot.slot,10);
  assert.equal(f.writes(),1);
});
test('a rejected reserve proof never publishes the concurrently captured manifest',async()=>{
  const f=fixture(async()=>({status:'unfunded',verified:false}));
  await assert.rejects(f.run(),/verified finalized funding receipt/);
  assert.equal(f.captured(),1);
  assert.equal(f.writes(),0);
  assert.deepEqual(f.state.communityDrops,{});
});
test('a rejected readiness proof cannot publish raw archive evidence from early capture',async()=>{
  let publications=0;
  const f=fixture(async()=>({status:'unfunded',verified:false}),{snapshotArchive:{identity:'a'.repeat(64),
    save:async()=>{publications++;},read:async()=>{}}});
  await assert.rejects(f.run(),/verified finalized funding receipt/);
  assert.equal(f.captured(),1);
  assert.equal(publications,0);
  assert.equal(f.writes(),0);
});

test('failed readiness keeps the shared prepare job alive until late capture failure drains',async()=>{
  let release,started=0,settled=false;
  const gate=new Promise(resolve=>{release=resolve;});
  const f=fixture(async()=>({status:'unfunded',verified:false}),{captureSnapshot:async()=>{
    started++;await gate;throw Error('late capture failure');
  }});
  const first=f.run().then(value=>{settled=true;return value;},error=>{settled=true;throw error;});
  const firstRejection=assert.rejects(first,/verified finalized funding receipt/);
  await new Promise(resolve=>setImmediate(resolve));const settledBeforeCapture=settled;
  const secondRejection=assert.rejects(f.run(),/verified finalized funding receipt/);
  await new Promise(resolve=>setImmediate(resolve));const capturesBeforeRelease=started;
  release();await Promise.all([firstRejection,secondRejection]);
  assert.equal(settledBeforeCapture,false,'readiness failure cannot release a job while capture still runs');
  assert.equal(capturesBeforeRelease,1,'same prepare intent cannot overlap expensive captures');
  assert.equal(started,1);assert.equal(f.writes(),0);
});

test('failed readiness drains an archive callback that awaits readiness without deadlock',{timeout:2000},async()=>{
  let release,publications=0,settled=false;
  const gate=new Promise(resolve=>{release=resolve;});
  const f=fixture(async()=>({status:'unfunded',verified:false}),{
    snapshotArchive:{identity:'a'.repeat(64),save:async()=>{publications++;},read:async()=>{}},
    captureSnapshot:async({onEvidence})=>{await gate;await onEvidence({raw:true},{});throw Error('unreachable');},
  });
  const pending=f.run().finally(()=>{settled=true;});
  const rejected=assert.rejects(pending,/verified finalized funding receipt/);
  await new Promise(resolve=>setImmediate(resolve));const settledBeforeCallback=settled;
  release();await rejected;
  assert.equal(settledBeforeCallback,false);assert.equal(publications,0);assert.equal(f.writes(),0);
});
