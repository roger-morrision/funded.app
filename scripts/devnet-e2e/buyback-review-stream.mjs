// Observe only the scoped root transport subprocess, never an app/worker PID.
import assert from 'node:assert/strict';import {VersionedTransaction} from '@solana/web3.js';
import {buybackHash} from './buyback-worker-acceptance.mjs';import {productionCandidateBytes,requireProductionSpec} from './buyback-production-review.mjs';
export function observeProductionReviewStream(processHandle,{initialSpec,initialPlanDigest,build,persistCandidate,
 onCandidate=async()=>{throw Error('Exact production candidate root approval is absent.');},approveCandidate=async()=>{throw Error('Production approval transport is absent.');},now=Date.now}){
 return new Promise((resolve,reject)=>{let buffer='',failure=null,pending=null,final=null,seen=false;
  const fail=error=>{failure||=error;processHandle.kill('SIGKILL');};
  const line=text=>{let row;try{row=JSON.parse(text);}catch(error){fail(error);return;}
   if(row.event==='production-candidate-awaiting-root'){
    if(seen){fail(Error('A second production candidate cannot replace the original review.'));return;}seen=true;
    pending=Promise.resolve().then(async()=>{
     const candidate=row.candidate;assert.equal(candidate.initialPlanDigest,initialPlanDigest);requireProductionSpec(initialSpec,candidate.spec);
     assert.equal(buybackHash(productionCandidateBytes(candidate)),row.candidateDigest);const tx=VersionedTransaction.deserialize(Buffer.from(candidate.spec.unsignedTransactionBase64,'base64'));
     assert.equal(buybackHash(tx.message.serialize()),row.messageHash);assert.equal(candidate.messageHash,row.messageHash);assert.equal(buybackHash(tx.serialize()),candidate.wireHash);
     const saved=await persistCandidate(structuredClone(row));assert(typeof saved?.read==='function','Durable production proposal must be reread before approval.');if(failure)throw failure;
     const approval=await onCandidate(structuredClone(row));if(failure)throw failure;
     assert.equal(buybackHash(await saved.read()),row.candidateDigest,'Persisted production wire changed during review.');
     assert.equal(approval.action,'approve-production-candidate');assert.equal(approval.digest,row.candidateDigest);assert.equal(approval.messageHash,row.messageHash);
     assert.equal(approval.initialPlanDigest,initialPlanDigest);assert.equal(approval.build,build);assert.equal(approval.source,initialSpec.source);
     if(initialSpec.lifetimePolicy==='one-confirmed-after-template-review')assert.equal(approval.allowFreshSigningLifetime,true,'Root must explicitly approve one fresh signing lifetime.');
     assert(now()<Date.parse(initialSpec.deadlineAt)-30000,'Original watchdog expired during production review.');
     await approveCandidate({...approval,candidateDigest:row.candidateDigest});
    }).catch(fail);
   }else if(typeof row.exitCode==='number'&&row.result)final=row;
  };
  processHandle.stdout.on('data',chunk=>{buffer+=String(chunk);if(buffer.length>1000000){fail(Error('Production review stream exceeded its bound.'));return;}let i;while((i=buffer.indexOf('\n'))>=0){const text=buffer.slice(0,i);buffer=buffer.slice(i+1);if(text.trim())line(text);}});
  processHandle.on('error',fail);processHandle.stderr.on('data',()=>{});
  processHandle.on('close',async code=>{if(buffer.trim())line(buffer);await pending;
   if(failure)return reject(failure);if(code!==0||!final)return reject(Error('Root transport ended without its original durable result.'));resolve(final);
  });
 });
}
