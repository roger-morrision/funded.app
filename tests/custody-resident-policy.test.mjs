import test from 'node:test';import assert from 'node:assert/strict';
test('custody resident policy rejects caller roles evaluators and copied private bindings before native reads',async()=>{
 const {verifyCustodyResidentPolicy,requireCustodyResidentPolicy}=await import('../server/custody-resident-policy.mjs');let calls=0;
 assert.equal(await verifyCustodyResidentPolicy({binding:{role:'authority',store:{read:()=>{calls++;}}},genesisHash:'test',authority:'test',reservationId:'test'}),null);assert.equal(calls,0);assert.throws(()=>requireCustodyResidentPolicy({policyChecked:true},{}),/actual|private|resident/i);
});
