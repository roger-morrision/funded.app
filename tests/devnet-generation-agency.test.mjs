import test from 'node:test';import assert from 'node:assert/strict';
import {generationBoundaryFixture} from './helpers/devnet-generation-boundary-fixture.mjs';
import {executeAgencyJournal} from '../server/agency-execution-journal.mjs';
import {runAgencyMilestone} from '../server/agency-buyback-executor.mjs';
import {runAgencyPromotion} from '../server/agency-promotion-executor.mjs';
import {runAgencyCycle} from '../scripts/run-agency-worker.mjs';
import {generationBoundaryHash} from '../server/devnet-generation-financial-boundary.mjs';
import {deferredBoundarySigningFixture,selectUnavailableGeneration,archivalExpiryBoundaryFixture,nativeCryptoBoundaryOriginal} from './helpers/devnet-generation-boundary-fixture.mjs';
test('direct agency journal refuses a copied source admission before new ownership or signing',async()=>{
 const f=generationBoundaryFixture(),intent={cluster:'devnet',mint:f.mint,programId:f.programId,approvedHash:f.approvedHash,agent:1};
 await assert.rejects(executeAgencyJournal({...f,key:`agency:${f.mint}:1:0`,intent}),/generation|admission/i);assert.deepEqual(f.effects,{writes:0,prepare:0,sign:0,send:0,post:0});assert.deepEqual(f.state,{});
});
test('both full and buyback-only agency cycles refuse copied admission before deployment or publisher work',async()=>{
 for(const buybacksOnly of [false,true]){const f=generationBoundaryFixture();await assert.rejects(runAgencyCycle({...f,config:{execute:true,buybacksOnly},readDeployment:f.prepare,publisher:{verifyAccount:f.prepare},promotion:f.prepare,milestone:f.prepare,dispatch:f.prepare}),/generation|admission/i);assert.equal(f.effects.prepare,0);assert.equal(f.effects.sign+f.effects.send+f.effects.post,0);}
});
test('historical agency proof-only reconciliation retains full originals without source authority',async()=>{
 const f=generationBoundaryFixture(),intent={cluster:'devnet',mint:f.mint,programId:f.programId,approvedHash:f.approvedHash,agent:1},key=`agency:${f.mint}:1:0`,wire='synthetic-retained-original';
 f.state.v3AgencyExecutions={[key]:{key,intent,intentHash:generationBoundaryHash(intent),signature:'synthetic-signature',signedTransaction:wire,status:'verification-pending'}};
 assert.equal((await executeAgencyJournal({...f,key,intent,reconcileOnly:true,prove:async()=>({signature:'synthetic-signature',finalized:true,balanceDeltaVerified:true,slot:100})})).status,'finalized');
 assert.equal(f.state.v3AgencyExecutions[key].signedTransaction,wire);assert.equal(f.effects.sign+f.effects.send+f.effects.prepare,0);
});
test('agency expiry permanently preserves the cryptographic original evidence and lifetime across reopen without replacement or send',async()=>{
 const f=archivalExpiryBoundaryFixture(),intent={cluster:'devnet',mint:f.mint,programId:f.programId,approvedHash:f.approvedHash,agent:1},key=`agency:${f.mint}:1:0`;
 await executeAgencyJournal({...f,intent,key});const original=structuredClone(f.state.v3AgencyExecutions[key]),wireHash=nativeCryptoBoundaryOriginal(original);assert.equal(f.effects.sign,1);assert.equal(f.effects.send,1);
 f.expire();f.connection.getAccountInfoAndContext=async()=>({context:{slot:1001},value:{}});assert.equal((await executeAgencyJournal({...f,intent,key})).status,'verification-pending');assert.deepEqual(f.state.v3AgencyExecutions[key],original,'A non-absent native receipt cannot retire or erase the original.');
 f.connection.getAccountInfoAndContext=async()=>({context:{slot:1001},value:null});const expired=await executeAgencyJournal({...f,intent,key});assert.equal(expired.status,'expired-unlanded');let row=f.state.v3AgencyExecutions[key];
 assert.deepEqual(row.retiredOriginal,original);assert.equal(nativeCryptoBoundaryOriginal(row.retiredOriginal),wireHash);assert.equal(row.retiredOriginalHash,generationBoundaryHash(original));assert.equal(row.signingStartedAt,original.signingStartedAt);assert.deepEqual(row.expiredAttempts.at(-1).original,original);assert.equal(row.expiredAttempts.at(-1).originalHash,row.retiredOriginalHash);
 const persisted=JSON.parse(JSON.stringify(f.state)),store={read:async()=>structuredClone(persisted),update:async work=>work(persisted)},before=structuredClone(persisted);
 f.connection.isBlockhashValid=async()=>({context:{slot:2000},value:true});
 for(let n=0;n<3;n++){const result=await executeAgencyJournal({...f,store,intent,key,prepare:()=>assert.fail('Retired original cannot prepare again.')});assert.equal(result.status,'expired-unlanded');assert.equal(result.signature,original.signature);assert.equal(result.replacementAllowed,false);assert.equal(result.originalRetained,true);}
 assert.deepEqual(persisted,before);assert.equal(f.effects.sign,1);assert.equal(f.effects.send,1);assert.equal(nativeCryptoBoundaryOriginal(persisted.v3AgencyExecutions[key].retiredOriginal),wireHash);
});
test('uncertain agency signing cannot acquire another signer after its old preparation lease expires',async()=>{
 const f=deferredBoundarySigningFixture(),intent={cluster:'devnet',mint:f.mint,programId:f.programId,approvedHash:f.approvedHash,agent:1},key=`agency:${f.mint}:1:0`;
 const first=executeAgencyJournal({...f,intent,key});await f.started;f.advance();
 const second=executeAgencyJournal({...f,intent,key});await new Promise(r=>setImmediate(r));const signed=f.effects.sign;
 f.release();await Promise.allSettled([first,second]);assert.equal(signed,1,'A lease cannot rearm an authority signer with an unknown response.');
});
test('late agency full original archives before newly required generation admission refuses transport',async t=>{
 const f=deferredBoundarySigningFixture(),intent={cluster:'devnet',mint:f.mint,programId:f.programId,approvedHash:f.approvedHash,agent:1},key=`agency:${f.mint}:1:0`;
 const pending=executeAgencyJournal({...f,intent,key});await f.started;selectUnavailableGeneration(t);f.advance();f.release();
 await assert.rejects(pending,/generation|policy|admission/i);assert(f.state.v3AgencyExecutions[key].signedTransaction);assert.equal(f.effects.sign,1);assert.equal(f.effects.send,0);
});
test('direct agency buyback and promotion refuse before price signing or external post work',async()=>{
 for(const run of [runAgencyMilestone,runAgencyPromotion]){
  const f=generationBoundaryFixture();await assert.rejects(run({...f,agent:1,readContext:f.prepare,readObservation:f.prepare,journal:f.prepare,outbox:{get:f.prepare,enqueue:f.prepare},publisher:{verifyPost:f.prepare}}),/generation|admission/i);
  assert.equal(f.effects.prepare,0);assert.equal(f.effects.post,0);assert.deepEqual(f.state,{});
 }
});
