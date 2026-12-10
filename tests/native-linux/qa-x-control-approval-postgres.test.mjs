import test from'node:test';import assert from'node:assert/strict';import{DIR}from'../helpers/qa-root-control-fixture.mjs';import{qaXControlFixture}from'../helpers/qa-x-control-fixture.mjs';
test('genuine root standby and reserving deny X drafts and closed control stops approval delivery after awaited reads',async t=>{
 const f=await qaXControlFixture(t,{missing:true});assert.throws(()=>f.make());assert.deepEqual(f.counts(),{reads:0,drafts:0,approvals:0,quotes:0,sends:0,signs:0});
 f.root.put(DIR+'/control.json',f.root.control);f.obtain();await assert.rejects(async()=>f.make().send(f.transaction()));assert.equal(f.counts().drafts,0);assert.equal(f.counts().approvals,0);assert.equal(f.counts().quotes,0);
 await f.seedHistoricalUnsigned();f.root.publish('ARMED');const transport=f.make();assert.equal(f.counts().drafts,0);assert.equal(f.counts().approvals,0);assert.equal(f.counts().signs,0);
 let closed=false;f.onRead(async()=>{if(!closed){closed=true;f.root.publish('CLOSED');}});await assert.rejects(transport.pendingRequest(),e=>e.code==='QA_ROOT_CONTROL_REFUSED');assert(closed);assert.equal(f.counts().drafts,0);assert.equal(f.counts().approvals,0);assert.equal(f.counts().signs,0);
});
