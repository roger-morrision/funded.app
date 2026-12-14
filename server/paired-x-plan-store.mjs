// Selected immutable paired plans only. No generic scheduler/store mutation API.
import assert from 'node:assert/strict';
import {requirePostgresStoreIdentity} from './postgres-store.mjs';
import {createPairedClaimJournal} from './paired-claim-journal.mjs';
import {requirePairedXContext} from './paired-x-context.mjs';

export function requirePairedXSavedPlan(row){
 assert(row?.intent?.kind==='x'&&row.plan&&row.phases?.funding?.proof&&row.phases.funding.original,'Native journal-funded paired X plan required.');
 const {contextHash,plan}=requirePairedXContext(row.plan.context,{intent:row.intent}),funding=row.phases.funding;
 assert.deepEqual(row.plan,plan,'Saved paired X plan differs.');assert.equal(contextHash,row.plan.contextHash);
 assert.equal(plan.fundingProofHash,funding.proof.proofHash);assert.equal(plan.fundingSignature,funding.original.signature);assert.equal(plan.context.fundingWireHash,funding.original.wireHash);
 return structuredClone(plan);
}
export function createPairedXPlanStore({store,connection}){
 requirePostgresStoreIdentity(store);const journal=createPairedClaimJournal({store,connection});
 return Object.freeze({
  async readPlan({generationId,intentId}){const row=await journal.readIntent({generationId,intentId});return row?requirePairedXSavedPlan(row):null;},
  stop(){journal.stop();},drain:()=>journal.drain(),
 });
}
