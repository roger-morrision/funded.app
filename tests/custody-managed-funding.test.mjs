import test from 'node:test';import assert from 'node:assert/strict';
test('managed funding publication refuses JSON native receipts and callback stores before any access',async()=>{
 const {publishCustodyManagedFunding,requireCustodyManagedFundingEvidence}=await import('../server/custody-managed-funding.mjs');let touched=0;
 await assert.rejects(publishCustodyManagedFunding({store:{read:()=>{touched++;}},generation:{},original:{archived:true},proof:{nativeVerified:true}}),/actual|owned|private|archive/i);assert.equal(touched,0);assert.throws(()=>requireCustodyManagedFundingEvidence({funded:true},{}),/actual|private|funding/i);
});
