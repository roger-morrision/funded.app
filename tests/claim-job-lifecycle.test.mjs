import test from 'node:test';
import assert from 'node:assert/strict';
import { processLifecycle } from '../server/process-lifecycle.mjs';
import { createClaimJobs } from '../server/v3-claim-jobs.mjs';
import { createWalletClaimJobs } from '../server/v3-wallet-claim-jobs.mjs';

test('an admitted HTTP handler can create a wallet actor after HTTP seal and its 202 does not release claim ownership', async () => {
  const { promise: httpGate, resolve: releaseHttp } = Promise.withResolvers();
  const { promise: claimGate, resolve: releaseClaim } = Promise.withResolvers();
  const responses = [];
  const respond = (_res, status, data) => { responses.push({ status, data }); };
  const { runClaimJob, observeClaimJob } = createWalletClaimJobs({ respond, waitMs:1, maxCompleted:1 });
  const run = createClaimJobs();
  let starts = 0;
  const admitted = processLifecycle.runRoot({ group:'http', name:'fixture-http' }, async () => {
    await httpGate;
    return runClaimJob({ key:'accepted', input:{}, deadlineAt:Date.now()+10_000, res:{},
      start:async target => {
        starts++;
        await claimGate;
        target.captured.value = { status:200, data:{ ok:true } };
      } });
  });
  processLifecycle.sealRoots(['http']);
  const httpDrained = processLifecycle.drain(['http']);
  releaseHttp();
  await admitted;
  assert.equal(responses.at(-1).status, 202);
  await httpDrained;
  processLifecycle.sealRoots(['claim']);

  try {
    let drained = false;
    const drain = processLifecycle.drain(['claim']).then(() => { drained = true; });
    await new Promise(setImmediate);
    assert.equal(drained, false);
    for (const refused of [
      () => run({ key:'new-combined', start:() => starts++, res:{}, respond }),
      () => runClaimJob({ key:'new-wallet', input:{}, deadlineAt:Date.now()+10_000, start:() => starts++, res:{} }),
    ]) {
      await refused();
      assert.equal(responses.at(-1).status, 503);
    }
    assert.equal(starts, 1);
    releaseClaim();
    await drain;
    assert.deepEqual(await observeClaimJob({ key:'accepted' }), { status:200, data:{ ok:true } });
  } finally {
    releaseClaim();
  }
});
