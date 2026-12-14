import test from 'node:test';
import assert from 'node:assert/strict';
import {PublicKey} from '@solana/web3.js';
import {createV3RewardFundingRoutes} from '../server/routes/v3-reward-funding.mjs';

async function helper() {
  const module = await import('../server/v3-funding-proof-deadline.mjs').catch(() => ({}));
  assert.equal(typeof module.withFundingProofDeadline, 'function', 'funding proofs need an abortable deadline');
  return module.withFundingProofDeadline;
}

test('slow funding proof aborts its transport and prevents late reconciliation writes', async () => {
  const run = await helper();
  let signal, writes = 0, lateWrite;
  const store = { update: async change => { writes++; return change({}); } };
  await assert.rejects(run({ timeoutMs:20, store, url:'http://unused.invalid',
    connectionFactory:(_url, options) => ({ getAccountInfo:() => options.fetch('http://unused.invalid') }),
    transport:(_url, options) => { signal = options.signal; return new Promise(() => {}); },
  }, async context => {
    try { await context.connection.getAccountInfo(); }
    finally { lateWrite = Promise.resolve().then(()=>context.store.update(() => true)).catch(error => error); }
  }), error => error.code === 'V3_PROOF_TIMEOUT');
  assert.equal(signal.aborted, true);
  assert.equal((await lateWrite).code, 'V3_PROOF_TIMEOUT');
  assert.equal(writes, 0);
});

test('completed funding proof returns evidence and keeps the ordinary connection usable', async () => {
  const run = await helper();
  const ordinary = { getAccountInfo:async () => ({ verified:true }), sendTransaction:async () => 'ordinary-send' };
  const completed = await run({ timeoutMs:100, url:'http://unused.invalid', store:{},
    connectionFactory:() => ordinary,
  }, async ({connection}) => {
    assert.throws(() => connection.sendTransaction(), /read-only/);
    return connection.getAccountInfo();
  });
  assert.deepEqual(completed.value, {verified:true});
  assert.equal(await ordinary.sendTransaction(), 'ordinary-send');
});

test('a timed out proof never starts persistence that can commit after its response',async()=>{
  const run=await helper();
  let writes=0,entered=0;
  const store={read:async()=>({value:0}),update:async change=>{
    entered++;change({value:0});
    await new Promise(resolve=>setTimeout(resolve,45));
    writes++;
  }};
  await assert.rejects(run({timeoutMs:10,store,url:'http://unused.invalid',connectionFactory:()=>({})},async context=>{
    await context.store.update(current=>{current.value=1;});
    await new Promise(resolve=>setTimeout(resolve,60));
  }),error=>error.code==='V3_PROOF_TIMEOUT');
  await new Promise(resolve=>setTimeout(resolve,65));
  assert.equal(entered,0,'read-only proof must not enter actual persistence');
  assert.equal(writes,0,'timeout response cannot precede a late commit');
});

test('successful draft reconciliation commits outside the deadline with original concurrency validation',async()=>{
  const run=await helper();
  let saved={value:0},writes=0;
  const store={read:async()=>saved,update:async change=>{
    const next=structuredClone(saved);change(next);
    await new Promise(resolve=>setTimeout(resolve,45));
    saved=next;writes++;
  }};
  const prepare=()=>run({timeoutMs:10,store,url:'http://unused.invalid',connectionFactory:()=>({})},async context=>{
    const original=await context.store.read();
    await context.store.update(current=>{
      assert.equal(current.value,original.value,'concurrent state must still match');
      current.value++;
    });
    assert.equal((await context.store.read()).value,original.value+1);
    return 'verified';
  });
  const successful=await prepare();
  assert.equal(saved.value,0);
  assert.equal(writes,0);
  await successful.commit();
  assert.equal(saved.value,1);
  assert.equal(writes,1);
  const conflicted=await prepare();
  saved={value:9};
  await assert.rejects(conflicted.commit(),/concurrent state must still match/);
  assert.equal(saved.value,9);
  assert.equal(writes,1);
});

function routeFixture(loadSettlement) {
  const mint=new PublicKey(new Uint8Array(32).fill(1)).toBase58(), programId=PublicKey.default.toBase58();
  const signature='2'.repeat(88),router='verified-router';
  const state={launches:{[mint]:{mint,cluster:'devnet',onchainVerified:true,creatorWallet:programId,
    pumpFeeRoute:{scope:'per-mint-v3',programId,initialAuthority:programId}}},
  collections:{[signature]:{mint,signature,cluster:'devnet',scope:'per-mint-v3',status:'collected',
    onchainVerified:true,attribution:'mint-verified',programId,claimId:'a'.repeat(64),router,collectedLamports:'1000'}},
  v3Settlements:{[signature]:{mint,cluster:'devnet',status:'finalized',collectionSignature:signature,
    settlementSignature:signature,allocationPlan:{status:'allocated-not-funded'}}}};
  let response,connections=0,writes=0;
  const route=createV3RewardFundingRoutes({body:async()=>({mint,collectionSignature:signature,action:'creator-reward-funding'}),
    requireAuthorized:()=>true,store:{read:async()=>state,update:async()=>{writes++;throw Error('Unexpected mutation');}},
    solanaCluster:'devnet',solanaRpcUrl:'http://unused.invalid',v3AuthorityKeypair:()=>({publicKey:PublicKey.default}),
    env:{FUNDED_V3_AUTO_DISBURSEMENT_ENABLED:'true',FUNDED_V3_CREATOR_REWARD_FUNDING_ENABLED:'true',
      FUNDED_V3_FEE_ROUTER_PROGRAM_ID:programId,FUNDED_V3_PROGRAM_DATA_SHA256:'a'.repeat(64)},
    connectionFactory:()=>{connections++;return {getAccountInfo:()=>new Promise(()=>{})};},
    verifyReadiness:async()=>({ready:true,configuredRouter:router,protectedPolicy:false}),
    rewardChainFactory:()=>({readiness:async()=>({constrainedPayouts:true}),ensureVault:()=>{throw Error('Unexpected initialization');}}),
    proofTimeoutMs:20,loadSettlement,respond:(_res,status,data)=>{response={status,data};},
  });
  return {run:async()=>{await route({method:'POST'},{},new URL('http://unused.invalid/api/keeper/disburse-v3'));
    return {response,connections,writes};}};
}

test('funding route answers a stalled selected proof with retryable503 before any mutation connection',async()=>{
  const fixture=routeFixture(({connection})=>connection.getAccountInfo());
  const {response,connections,writes}=await fixture.run();
  assert.equal(response.status,503);
  assert.equal(response.data.code,'V3_PROOF_TIMEOUT');
  assert.equal(response.data.retryable,true);
  assert.equal(connections,1);
  assert.equal(writes,0);
});

test('funding route retains settlement proof rejection when reads finish within the deadline',async()=>{
  const {response,connections,writes}=await routeFixture(async()=>null).run();
  assert.equal(response.status,409);
  assert.match(response.data.error,/settlement proof is unavailable/);
  assert.equal(connections,1);
  assert.equal(writes,0);
});
