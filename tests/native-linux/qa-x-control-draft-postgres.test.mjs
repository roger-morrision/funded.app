import test from'node:test';import assert from'node:assert/strict';import{qaXControlFixture}from'../helpers/qa-x-control-fixture.mjs';
test('genuine ARMED control alone cannot admit a new selected X actor draft quote or wallet approval',async t=>{
 const f=await qaXControlFixture(t);f.obtain();f.root.publish('ARMED');
 await assert.rejects(f.make().send(f.transaction()),/X|unsupported|selected/i);assert.equal(f.counts().quotes,0);assert.equal(f.counts().drafts,0);assert.equal(f.counts().approvals,0);assert.equal(f.counts().signs,0);assert.equal((await f.ledger.read()).v3CreatorRewardFunding[f.source].xWalletPreFunding.attempts.automation,undefined);
});
