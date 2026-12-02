import assert from 'node:assert/strict';
import test from 'node:test';
import {PublicKey} from '@solana/web3.js';
import {setImmediate} from 'node:timers/promises';
import {reserveEnvironment,reserveFixture,assertFunded,mustComplete} from './fixtures/airdrop-reserve-fixture.mjs';

test('a slow directory mint returns bounded explicit partial coverage and never blocks its selected scope', {timeout:4000}, async t=>{
  reserveEnvironment(t);const f=reserveFixture({rows:6,reserveReadTimeoutMs:50});
  const gate=f.hold(0);const directory=f.request();
  try{
    await gate.entered.promise;
    const response=await mustComplete(directory);
    assert.equal(response.status,200);
    assert.equal(response.data.coverage.complete,false);
    assert.equal(response.data.coverage.total,6);
    assert.equal(response.data.claimPolicy.status,'incomplete');
    assert.ok(response.data.coverage.pendingMints.includes(String(f.target.mint)));
    assert.equal(response.data.reserves.find(row=>row.mint===String(f.target.mint)).verified,false);
    assertFunded(await f.selected(),f.target);
  }finally{f.releaseAll();await directory;}
});

for(const alternate of [false,true])test('late '+(alternate?'alternate-provider':'primary-provider')+' program read cannot start reserve/count RPCs or overwrite partial cache',{timeout:4000},async t=>{
  reserveEnvironment(t);const f=reserveFixture({rows:6,reserveReadTimeoutMs:30});
  if(alternate)process.env.FUNDED_PROGRAM_EVIDENCE_RPC_URL='https://alternate.fixture.invalid';
  const gate=f.hold(alternate?1:0,new PublicKey(new Uint8Array(32).fill(31))),directory=f.request();
  try{
    await gate.entered.promise;const response=await mustComplete(directory);
    assert.equal(response.data.coverage.complete,false);const before=f.snapshot();
    gate.release.resolve();for(let i=0;i<20;i++)await setImmediate();
    assert.deepEqual(f.snapshot(),before,'no follow-on RPC after the deadline');
    assert.deepEqual(await f.request(),response,'late proof completion cannot replace the partial cache');
  }finally{f.releaseAll();await directory;}
});
