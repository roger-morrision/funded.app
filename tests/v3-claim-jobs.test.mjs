import test from 'node:test';
import assert from 'node:assert/strict';
import { createClaimJobs } from '../server/v3-claim-jobs.mjs';

test('a slow combined claim answers 202 then returns the finished result on the next call', async () => {
  const run = createClaimJobs({ waitMs:20, keepMs:10 });
  let starts = 0, release;
  const gate = new Promise(resolve => { release = resolve; });
  const start = async target => { starts++; await gate; target.captured.value = { status:200, data:{ ok:true } }; };
  const out = [];
  const respond = (res, status, data) => out.push({ status, data });
  await run({ key:'k', start, respond, res:{} });
  await run({ key:'k', start, respond, res:{} });
  assert.equal(out[0].status, 202);
  assert.equal(out[0].data.status, 'verifying');
  assert.equal(out[1].status, 202);
  release();
  await run({ key:'k', start, respond, res:{} });
  assert.deepEqual(out[2], { status:200, data:{ ok:true } });
  assert.equal(starts, 1);
});
