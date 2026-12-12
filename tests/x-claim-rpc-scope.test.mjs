import test from 'node:test';
import assert from 'node:assert/strict';
import {createServer} from 'node:http';
import {createXClaimRpcScope} from '../server/x-claim-rpc-scope.mjs';
import {withFundingProofDeadline} from '../server/v3-funding-proof-deadline.mjs';
import {Message} from '@solana/web3.js';
import {createV3Routes} from '../server/routes/v3-routes.mjs';
import {xPrefundingBankFixture} from './helpers/x-wallet-prefund-bank-fixture.mjs';

test('X RPC scopes reuse one ordinary facade while keeping abortable proof configurations separate',()=>{
 const calls=[],factory=(...args)=>{calls.push(args);return{getTransaction:async()=>null,getSlot(){return this;}};};
 const scope=createXClaimRpcScope(factory,'offline'),a=scope(),b=scope('offline');assert.equal(a,b);assert.equal(calls.length,1);
 const fetch=()=>{},options={commitment:'finalized',fetch},proof=scope('offline',options),nextProof=scope('offline',options);
 assert.notEqual(proof,a);assert.notEqual(proof,nextProof);assert.equal(calls[1][1],options);assert.equal(calls[1][1].fetch,fetch);
 const other=createXClaimRpcScope(factory,'offline');assert.notEqual(other(),a);
 assert.throws(()=>scope('different'),/scope changed/);
});

test('X RPC scope keeps non-transaction methods on their actual fresh connection receiver',async()=>{
 const raw={reads:0,getTransaction:async()=>null,getSlot(){this.reads++;return this;}};
 const scope=createXClaimRpcScope(()=>raw,'offline'),connection=scope();
 assert.equal(await connection.getSlot(),raw);assert.equal(await connection.getSlot(),raw);assert.equal(raw.reads,2);
});

test('a finalized payload cache never outlives its abortable funding proof scope',async()=>{
 const key='11111111111111111111111111111111',message=new Message({header:{numRequiredSignatures:1,numReadonlySignedAccounts:0,numReadonlyUnsignedAccounts:0},accountKeys:[key],recentBlockhash:key,instructions:[]});
 let reads=0,disposedRead;
 const factory=createXClaimRpcScope(()=>({getTransaction:async()=>{reads++;return{slot:1,meta:{err:null,fee:5000,preBalances:[10000],postBalances:[5000]},transaction:{message,signatures:['receipt']}};}}),'offline');
 const options={connectionFactory:factory,url:'offline',store:{read:async()=>({})},timeoutMs:1000};
 await withFundingProofDeadline(options,async({connection})=>{
  disposedRead=()=>connection.getTransaction('receipt',{commitment:'finalized'});
  await disposedRead();await disposedRead();assert.equal(reads,1);
 });
 await assert.rejects(async()=>disposedRead(),error=>error.code==='V3_PROOF_TIMEOUT');assert.equal(reads,1);
 await withFundingProofDeadline(options,({connection})=>connection.getTransaction('receipt',{commitment:'finalized'}));assert.equal(reads,2);
});

test('the default X dispatcher carries funding proof cancellation into the SDK transport', async t => {
  const fixture = xPrefundingBankFixture(t, { count: 2 });
  const { wallet, programId, programDataSha256, intent: { mint } } = fixture.context;
  const before = await fixture.store.read();
  const fallbackRequests = [];
  const server = createServer(async (req, res) => {
    req.setEncoding('utf8');
    let body = '';
    for await (const part of req) body += part;
    const rpc = JSON.parse(body);
    fallbackRequests.push(rpc.method);
    res.setHeader('Content-Type', 'application/json');
    res.end(JSON.stringify({ jsonrpc: '2.0', id: rpc.id, result: 600 }));
  });
  await new Promise((resolve, reject) => server.once('error', reject).listen(0, '127.0.0.1', resolve));
  t.after(() => new Promise(resolve => { server.closeAllConnections(); server.close(resolve); }));
  const rpcUrl = `http://127.0.0.1:${server.address().port}`;
  const proofRequests = [], aborts = [];
  t.mock.method(globalThis, 'fetch', (target, options) => {
    const rpc = JSON.parse(options.body);
    proofRequests.push({ target: String(target), method: rpc.method, params: rpc.params });
    return new Promise((_, reject) => options.signal.addEventListener('abort', () => {
      aborts.push(options.signal.reason.code);
      reject(options.signal.reason);
    }, { once: true }));
  });

  const route = createV3Routes({ store: fixture.store, rewardStore: { read: async () => ({ schedules: {} }) },
    solanaCluster: 'devnet', solanaRpcUrl: rpcUrl, proofTimeoutMs: 500,
    env: { FUNDED_V3_X_CLAIMS_ENABLED: 'true', FUNDED_V3_CREATOR_REWARD_FUNDING_ENABLED: 'true',
      FUNDED_V3_FEE_ROUTER_PROGRAM_ID: programId, FUNDED_V3_PROGRAM_DATA_SHA256: programDataSha256 },
    xSession: async () => ({ user: { id: '123' } }),
    referralSession: async () => ({ wallet, expiresAt: Date.now() + 60000 }),
    v3AuthorityKeypair: () => fixture.signer, originAllowed: () => true,
    rewardChainFactory: () => ({ readiness: async () => ({ constrainedPayouts: true }) }),
    verifyReadiness: async ({ connection }) => { await connection.getSlot(); return { ready: false }; },
    xWalletPrefunding: () => assert.fail('The expired proof cannot reach funding execution'),
    respond: (res, status, data) => { res.result = { status, data }; },
  });
  const res = {};
  assert.equal(await route({ method: 'POST' }, res,
    new URL(`/api/tokens/${mint}/v3-x-claim-batch/execute`, 'http://local')), true);
  assert.deepEqual(fallbackRequests, [], 'The default SDK fetch must preserve the proof transport');
  assert.deepEqual(proofRequests, [{ target: rpcUrl, method: 'getSlot', params: [{ commitment: 'finalized' }] }]);
  assert.deepEqual(aborts, ['V3_PROOF_TIMEOUT']);
  assert.equal(res.result.status, 503);
  assert.equal(res.result.data.code, 'V3_PROOF_TIMEOUT');
  assert.deepEqual(await fixture.store.read(), before);
  assert.equal(fixture.signs + fixture.sends, 0);
});
