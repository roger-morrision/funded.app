import test from 'node:test';
import assert from 'node:assert/strict';
import { setImmediate as turn } from 'node:timers/promises';
import { createWalletClaimJobs } from '../server/v3-wallet-claim-jobs.mjs';
import { createV3XClaimRoutes } from '../server/routes/v3-x-claims.mjs';
import { createXBatchClaimJobs } from '../server/routes/v3-x-batch-claim-jobs.mjs';
import { createV3Routes } from '../server/routes/v3-routes.mjs';
import { createXAuth } from '../server/x-auth.mjs';
import { publicPostAllowed } from '../server/public-post-policy.mjs';
import { claimXRewardsBatch } from '../src/features/rewards/claim-x-reward.js';
import { walletPaying } from '../src/features/shared/wallet-claim.js';
import { rootControlFixture } from './helpers/qa-root-control-fixture.mjs';

const mint = '11111111111111111111111111111111';
const wallet = 'So11111111111111111111111111111111111111112';
const alternate = 'SysvarRent111111111111111111111111111111111';
const executePath = `/api/tokens/${mint}/v3-x-claim-batch/execute`;
const statusPath = `/api/tokens/${mint}/v3-x-claim-batch/status`;
const approvalId = 'a'.repeat(64);
const body = { expectedReceivingWallet: wallet };
const approval = {
  status: 'awaiting-wallet-signature', mode: 'x-recipient-wallet-v1', phase: 'payout',
  mint, wallet, recipient: wallet, feePayer: wallet, accountRentPayer: alternate,
  walletApprovalId: approvalId, transaction: 'unsigned fixture', quotedNetworkFeeLamports: '10000',
  maximumNetworkFeeLamports: '10000', maximumPriorityFeeLamports: '0',
  authorityAccountRentLamports: '0', maximumWalletDebitLamports: '10000',
};
const paid = { status: 'paid', mint, wallet, collections: ['fixture'], amountLamports: '300',
  payment: { signature: 'fixture payment', amount: '300', finalized: true, balanceDeltaVerified: true } };

function authenticatedBatchJobs(t, executeBatch, deadlineMs = 2000) {
  t.mock.timers.enable({ apis: ['setTimeout', 'Date'], now: 0 });
  const sessions = new Map();
  const auth = createXAuth({
    authPut: async (_kind, key, value) => sessions.set(key, value),
    authRead: async (_kind, key) => sessions.get(key),
    authDelete: async (_kind, key) => sessions.delete(key),
  });
  const phaseSession = { wallet, expiresAt: 60000 };
  const jobs = createXBatchClaimJobs({ waitMs: 10, deadlineMs, solanaCluster: 'devnet',
    originAllowed: () => true, env: { FUNDED_V3_X_CLAIMS_ENABLED: 'true' },
    xSession: req => auth.session(req.xToken), referralSession: async () => phaseSession,
    sessionsCurrent: async (req, binding) => (await auth.session(req.xToken))?.user.id === binding.userId
      && binding.wallet === phaseSession.wallet && Date.now() < binding.deadline,
    claimBody: async req => req.input, receivingWalletCurrent: async () => true,
    respond: (res, status, data) => { res.result = { status, data }; },
    executeBatch: (req, target) => executeBatch(jobs, req, target),
  });
  return {
    issue: () => auth.issue({ id: '123', username: 'synthetic' }), revoke: auth.revoke,
    post: async (xToken, path = executePath) => {
      const res = {};
      await jobs.handleBatchJob({ method: 'POST', xToken, input: body }, res, new URL(path, 'http://local'));
      return res.result;
    },
  };
}

test('a revoked X execute waiter cannot receive or consume the valid owner receipt', async t => {
  const finish = Promise.withResolvers();
  let starts = 0;
  const f = authenticatedBatchJobs(t, async (jobs, _req, target) => {
    starts++;
    await finish.promise;
    jobs.json(target, 200, paid);
  });
  const owner = await f.issue(), waiter = await f.issue();
  assert.notEqual(owner, waiter);
  const start = f.post(owner);
  await turn();
  t.mock.timers.tick(10);
  assert.equal((await start).data.status, 'verifying');
  const joining = f.post(waiter);
  await turn();
  assert.equal(starts, 1);
  await f.revoke(waiter);
  finish.resolve();
  assert.equal((await joining).status, 401);
  assert.deepEqual(await f.post(owner), { status: 200, data: paid });
  assert.equal(starts, 1, 'The next authorized execute must recover the retained receipt');
});

test('a retained expired X wallet preparation observes an original-only pending result', async t => {
  let starts = 0, resumes = 0;
  const f = authenticatedBatchJobs(t, async (jobs, _req, target) => {
    starts++;
    jobs.json(target, 202, approval);
    if (await jobs.awaitWalletInput(target)) resumes++;
  }, 30);
  const owner = await f.issue();
  assert.deepEqual(await f.post(owner), { status: 202, data: approval });
  t.mock.timers.tick(30);
  await turn();
  const expired = await f.post(owner, statusPath);
  assert.equal(expired.status, 409);
  assert.equal(expired.data.code, 'X_WALLET_CLAIM_PENDING');
  assert.equal(expired.data.status, 'verification-pending');
  assert.equal(expired.data.originalOnly, true);
  assert.equal(expired.data.retryable, false);
  assert.equal(expired.data.mint, mint);
  assert.equal(expired.data.wallet, wallet);
  assert.equal(starts, 1);
  assert.equal(resumes, 0);
});

test('a signed X batch 202 observes its exact job while the unsigned preparation is still published', async t => {
  t.mock.timers.enable({ apis: ['setTimeout', 'Date'], now: 0 });
  const jobs = createWalletClaimJobs({ waitMs: 10, respond: (res, status, data) => { res.result = { status, data }; } });
  const requests = [], progress = [];
  const gate = Promise.withResolvers();
  let signedStarts = 0, prompts = 0;
  const request = walletPaying(async (path, options) => {
    assert.equal(options.onClaimProgress, undefined);
    requests.push({ path, body: options.body });
    const key = options.body.walletApprovalId ?? 'base';
    const res = {};
    if (path === statusPath) return jobs.observeClaimJob({ key });
    await jobs.runClaimJob({ key, res, input: options.body, deadlineAt: 20000, start: async target => {
      if (key === 'base') {
        jobs.json(target, 202, approval);
        await jobs.awaitWalletInput(target);
        return;
      }
      signedStarts++;
      await gate.promise;
      jobs.json(target, 200, paid);
    } });
    return res.result;
  }, async () => { prompts++; return { walletSignedTransaction: 'synthetic signed original' }; });
  const pending = claimXRewardsBatch({ session: { address: wallet }, mint, assertCurrent() {},
    ensureSession: async () => true, request, onProgress: event => progress.push(event) });
  pending.catch(() => {});
  await turn();
  assert.equal(signedStarts, 1);
  t.mock.timers.tick(10);
  await turn();
  t.mock.timers.tick(1000);
  await turn();
  gate.resolve();
  assert.deepEqual(await pending, paid);
  assert.equal(prompts, 1);
  assert.equal(signedStarts, 1);
  assert.deepEqual(requests, [
    { path: executePath, body },
    { path: executePath, body: { ...body, walletApprovalId: approvalId, walletSignedTransaction: 'synthetic signed original' } },
    { path: statusPath, body: { ...body, walletApprovalId: approvalId } },
  ]);
  assert.deepEqual(progress, [
    { stage: 'preparing', mint, wallet },
    { stage: 'awaiting-wallet', phase: 'payout', mint, wallet },
    { stage: 'wallet-signed', phase: 'payout', mint, wallet },
    { stage: 'verifying', phase: 'payout', mint, wallet },
  ]);
});

function routes() {
  const sessions = { user: '123', wallet, expiresAt: Infinity, allowed: true };
  const env = { FUNDED_V3_X_CLAIMS_ENABLED: 'true', FUNDED_V3_FEE_ROUTER_PROGRAM_ID: alternate,
    FUNDED_V3_PROGRAM_DATA_SHA256: 'b'.repeat(64) };
  const gate = Promise.withResolvers();
  let reads = 0;
  const route = createV3XClaimRoutes({ env, solanaCluster: 'devnet', jobWaitMs: 10, deadlineMs: 2000,
    originAllowed: () => sessions.allowed, xSession: async () => ({ user: { id: sessions.user } }),
    referralSession: async () => ({ wallet: sessions.wallet, expiresAt: Math.min(Date.now() + 60000, sessions.expiresAt) }),
    body: async req => req.input, store: { read: async () => { reads++; await gate.promise; return {}; } },
    respond: (res, status, data) => { res.result = { status, data }; return true; },
  });
  const post = async (path = statusPath, input = body) => {
    const res = {};
    assert.equal(await route({ method: 'POST', input }, res, new URL(path, 'http://local')), true);
    return res.result;
  };
  return { post, sessions, env, gate, reads: () => reads };
}

test('X batch status refuses missing jobs and mismatched identities without starting execution', async t => {
  t.mock.timers.enable({ apis: ['setTimeout', 'Date'], now: 0 });
  const f = routes();
  assert.equal(publicPostAllowed(statusPath, { paths: new Set(), walletSignedV3: () => false }), true);
  assert.deepEqual(await f.post(), { status: 409, data: {
    status: 'verification-pending', code: 'X_WALLET_CLAIM_PENDING', mint, wallet,
    originalOnly: true, retryable: false, error: 'Check this same X claim and its original receipts before approving anything else.',
  } });
  const original = f.post(executePath, { ...body, walletApprovalId: approvalId, walletSignedTransaction: 'fixture wire' });
  await turn();
  t.mock.timers.tick(10);
  assert.equal((await original).data.status, 'verifying');
  const changed = async (property, value, input = body) => {
    const originalValue = f.sessions[property];
    f.sessions[property] = value;
    try { return await f.post(statusPath, input); } finally { f.sessions[property] = originalValue; }
  };
  assert.equal((await changed('user', '124', { ...body, walletApprovalId: approvalId })).data.originalOnly, true);
  assert.equal((await changed('wallet', alternate, { expectedReceivingWallet: alternate, walletApprovalId: approvalId })).data.originalOnly, true);
  assert.equal((await changed('wallet', alternate)).data.code, 'WALLET_CLAIM_CHANGED');
  assert.equal((await changed('user', 'not-an-x-id')).status, 401);
  assert.equal((await changed('expiresAt', 0)).status, 401);
  assert.equal((await changed('allowed', false)).status, 403);
  assert.equal((await f.post(statusPath.replace(mint, alternate), { ...body, walletApprovalId: approvalId })).data.originalOnly, true);
  assert.equal((await f.post(statusPath.replace(mint, 'invalid-mint'))).status, 400);
  assert.equal((await f.post(statusPath, { ...body, walletApprovalId: 'b'.repeat(64) })).data.originalOnly, true);
  assert.equal((await f.post(statusPath, { ...body, walletApprovalId: 'malformed' })).status, 400);
  assert.equal((await f.post(statusPath, { ...body, walletApprovalId: approvalId, walletSignedTransaction: 'fixture wire' })).status, 400);
  assert.equal((await f.post(statusPath, { ...body, walletSignedTransactions: [] })).status, 400);
  const current = f.post(statusPath, { ...body, walletApprovalId: approvalId });
  await turn();
  t.mock.timers.tick(10);
  assert.equal((await current).data.status, 'verifying');
  f.env.FUNDED_V3_PROGRAM_DATA_SHA256 = 'c'.repeat(64);
  assert.equal((await f.post(statusPath, { ...body, walletApprovalId: approvalId })).data.originalOnly, true);
  f.env.FUNDED_V3_PROGRAM_DATA_SHA256 = 'b'.repeat(64);
  t.mock.timers.tick(2000);
  assert.equal((await f.post(statusPath, { ...body, walletApprovalId: approvalId })).data.originalOnly, true);
  assert.equal(f.reads(), 1);
  f.gate.resolve();
});

test('X batch status fences a revoked session while waiting and retains bounded completed responses', async t => {
  t.mock.timers.enable({ apis: ['setTimeout', 'Date'], now: 0 });
  const f = routes();
  const execute = f.post(executePath);
  await turn();
  t.mock.timers.tick(10);
  assert.equal((await execute).status, 202);
  const poll = f.post(statusPath.replace(mint, `%31${mint.slice(1)}`));
  poll.catch(() => {});
  await turn();
  f.sessions.user = '';
  f.gate.resolve();
  assert.equal((await poll).status, 401);
  f.sessions.user = '123';
  assert.equal((await f.post(executePath)).data.error, 'This X account does not own the reward for this token.');
  assert.equal(f.reads(), 1, 'The revoked status response must not consume the execute result');
  assert.equal((await f.post()).data.error, 'This X account does not own the reward for this token.');
  assert.equal((await f.post()).data.error, 'This X account does not own the reward for this token.');
  assert.equal(f.reads(), 1);
  t.mock.timers.tick(120001);
  assert.equal((await f.post()).data.originalOnly, true);
  assert.equal(f.reads(), 1);
});

test('a lost execute response stays observable until completed X jobs reach their retention bound', async () => {
  const jobs = createWalletClaimJobs({ maxCompleted: 1, respond: (res, status, data) => { res.result = { status, data }; } });
  let starts = 0;
  async function execute(key) {
    const res = {};
    await jobs.runClaimJob({ key, res, input: {}, deadlineAt: Date.now() + 10000, start: async target => {
      starts++;
      jobs.json(target, 200, { key, starts });
    } });
    return res.result;
  }
  await execute('first');
  assert.deepEqual(await jobs.observeClaimJob({ key: 'first' }), { status: 200, data: { key: 'first', starts: 1 } });
  await execute('second');
  assert.equal(await jobs.observeClaimJob({ key: 'first' }), null);
  assert.deepEqual(await jobs.observeClaimJob({ key: 'second' }), { status: 200, data: { key: 'second', starts: 2 } });
  assert.equal(starts, 2);
  assert.deepEqual(await execute('second'), { status: 200, data: { key: 'second', starts: 3 } });
});

test('a delivered X preparation stays observable but a fresh execute checks the current ledger after it completes', async () => {
  const jobs = createWalletClaimJobs({ maxCompleted: 4, respond: (res, status, data) => { res.result = { status, data }; } });
  const finishPreparation = Promise.withResolvers();
  let starts = 0, ledgerPaid = false;
  async function execute() {
    const res = {};
    await jobs.runClaimJob({ key: 'base', res, input: body, deadlineAt: Date.now() + 10000, start: async target => {
      starts++;
      if (ledgerPaid) jobs.json(target, 200, paid);
      else {
        jobs.json(target, 202, approval);
        await finishPreparation.promise;
      }
    } });
    return res.result;
  }
  assert.deepEqual(await execute(), { status: 202, data: approval });
  assert.deepEqual(await execute(), { status: 202, data: approval });
  assert.equal(starts, 1, 'a delivered approval must not replace an active job');
  finishPreparation.resolve();
  await turn();
  assert.deepEqual(await jobs.observeClaimJob({ key: 'base' }), { status: 202, data: approval });
  ledgerPaid = true;
  assert.deepEqual(await execute(), { status: 200, data: paid });
  assert.equal(starts, 2);
});

test('an earlier X preparation does not consume a different terminal receipt of the same actor', async () => {
  const jobs = createWalletClaimJobs({ maxCompleted: 4, respond: (res, status, data) => { res.result = { status, data }; } });
  const finish = Promise.withResolvers();
  let starts = 0;
  async function execute() {
    const res = {};
    await jobs.runClaimJob({ key: 'base', res, input: body, deadlineAt: Date.now() + 10000, start: async target => {
      starts++;
      jobs.json(target, 202, approval);
      await finish.promise;
      jobs.json(target, 200, paid);
    } });
    return res.result;
  }
  assert.deepEqual(await execute(), { status: 202, data: approval });
  finish.resolve();
  await turn();
  assert.deepEqual(await execute(), { status: 200, data: paid });
  assert.equal(starts, 1, 'an execute poll may still recover the terminal receipt after different progress');
});

test('a status-delivered X approval stays observable without replaying on a fresh execute', async t => {
  t.mock.timers.enable({ apis: ['setTimeout', 'Date'], now: 0 });
  const ready = Promise.withResolvers(), finish = Promise.withResolvers();
  let starts = 0, ledgerPaid = false;
  const jobs = createXBatchClaimJobs({ waitMs: 10, deadlineMs: 2000, solanaCluster: 'devnet',
    originAllowed: () => true, env: { FUNDED_V3_X_CLAIMS_ENABLED: 'true' },
    xSession: async () => ({ user: { id: '123' } }), referralSession: async () => ({ wallet, expiresAt: 60000 }),
    sessionsCurrent: async () => true, claimBody: async req => req.input, receivingWalletCurrent: async () => true,
    respond: (res, status, data) => { res.result = { status, data }; },
    executeBatch: async (_req, target) => {
      starts++;
      if (ledgerPaid) jobs.json(target, 200, paid);
      else {
        await ready.promise;
        jobs.json(target, 202, approval);
        await finish.promise;
      }
    },
  });
  const post = async path => {
    const res = {};
    await jobs.handleBatchJob({ method: 'POST', input: body }, res, new URL(path, 'http://local'));
    return res.result;
  };
  const first = post(executePath), concurrent = post(executePath);
  await turn();
  t.mock.timers.tick(10);
  assert.equal((await first).data.status, 'verifying');
  assert.equal((await concurrent).data.status, 'verifying');
  assert.equal(starts, 1);
  const poll = post(statusPath);
  await turn();
  ready.resolve();
  assert.deepEqual(await poll, { status: 202, data: approval });
  assert.deepEqual(await post(statusPath), { status: 202, data: approval });
  finish.resolve();
  await turn();
  ledgerPaid = true;
  assert.deepEqual(await post(executePath), { status: 200, data: paid });
  assert.equal(starts, 2);
});

test('cancelling an exact X batch status poll stops further requests', async t => {
  t.mock.timers.enable({ apis: ['setTimeout', 'Date'], now: 0 });
  const controller = new AbortController();
  const paths = [];
  const pending = walletPaying(async (path, { signal }) => {
    paths.push(path);
    if (paths.length === 1) return { data: { status: 'verifying', retryable: true } };
    return new Promise(resolve => signal.addEventListener('abort', resolve, { once: true }));
  }, () => assert.fail('No approval should be requested'))(executePath, { method: 'POST', body, signal: controller.signal });
  await turn();
  t.mock.timers.tick(1000);
  await turn();
  const error = new Error('cancelled');
  controller.abort(error);
  await assert.rejects(pending, value => value === error);
  assert.deepEqual(paths, [executePath, statusPath]);
});

test('a wallet switch during a validated X progress callback prevents signed transport', async () => {
  const requests = [];
  let switched = false, prompts = 0;
  const request = walletPaying(async path => {
    requests.push(path);
    return { data: approval };
  }, async () => { prompts++; return { walletSignedTransaction: 'archived fixture' }; });
  await assert.rejects(claimXRewardsBatch({ session: { address: wallet }, mint, ensureSession: async () => true,
    assertCurrent() { if (switched) throw new Error('wallet changed'); }, request,
    async onProgress(event) { if (event.stage === 'wallet-signed') { await Promise.resolve(); switched = true; } },
  }), error => error.originalOnly === true && error.cause?.message === 'wallet changed');
  assert.equal(prompts, 1);
  assert.deepEqual(requests, [executePath]);
});

test('an original-only X batch response never advances the payout finality step', async () => {
  const steps = [];
  await assert.rejects(claimXRewardsBatch({ session: { address: wallet }, mint, ensureSession: async () => true,
    assertCurrent() {}, onStep: step => steps.push(step), request: async () => ({ data: {
      status: 'verification-pending', code: 'X_WALLET_CLAIM_PENDING', mint, wallet, originalOnly: true,
    } }),
  }), error => error.originalOnly === true);
  assert.deepEqual(steps, ['wallet', 'server']);
});

test('the selected-source dispatcher authenticates exact X status without financial admission', async t => {
  const root = rootControlFixture(t, { missing: true });
  const selectedMint = root.manifest.descriptor.mint;
  const tokenPath = `/api/tokens/${selectedMint}/v3-x-claim-batch`;
  let xReads = 0, walletReads = 0;
  const work = [];
  const unexpected = name => () => { work.push(name); throw Error(`Unexpected ${name}`); };
  const route = createV3Routes({
    env: { ...root.env, FUNDED_V3_X_CLAIMS_ENABLED: 'true' }, solanaCluster: 'devnet',
    store: { read: unexpected('claim read'), update: unexpected('claim write') },
    rewardStore: { read: unexpected('reward read'), transaction: unexpected('reward write') },
    connectionFactory: unexpected('RPC'), v3AuthorityKeypair: unexpected('signer'),
    submitTransaction: unexpected('send'), originAllowed: () => true,
    xSession: async req => { xReads++; return req.authenticated ? { user: { id: '123' } } : null; },
    referralSession: async () => { walletReads++; return { wallet, expiresAt: Date.now() + 60000 }; },
    body: async req => req.input,
    respond: (res, status, data) => { res.result = { status, data }; },
  });
  const post = async (suffix, authenticated) => {
    const res = {};
    assert.equal(await route({ method: 'POST', input: body, authenticated }, res,
      new URL(`${tokenPath}/${suffix}`, 'http://local')), true);
    return res.result;
  };
  const before = root.io();
  const anonymous = await post('status', false);
  const missing = await post('status', true);
  assert.equal(anonymous.status, 401);
  assert.equal(missing.status, 409);
  assert.equal(missing.data.code, 'X_WALLET_CLAIM_PENDING');
  assert.equal(missing.data.originalOnly, true);
  assert.equal(xReads, 3, 'Status performs its initial and final X authorization');
  assert.equal(walletReads, 2, 'Status performs its initial and final wallet authorization');
  assert.equal(root.io(), before, 'Status never consults financial admission control');
  for (const suffix of ['execute', 'status/extra']) {
    const guarded = await post(suffix, true);
    assert.equal(guarded.status, 409);
    assert.equal(guarded.data.status, 'qa-source-isolation');
  }
  assert(root.io() > before, 'The selected-source guard remains active on other POSTs');
  assert.deepEqual(work, []);
});
