import test from 'node:test';
import assert from 'node:assert/strict';
import { PublicKey } from '@solana/web3.js';
import { createV3BuybackRoutes } from '../../server/routes/v3-buyback.mjs';

const mint = new PublicKey('So11111111111111111111111111111111111111112').toBase58();
const authority = new PublicKey('11111111111111111111111111111111');
const programId = new PublicKey('9E7wuzUbNLpauYH5BR6qPmg6mjb5qsZJW96zjLJELfCf').toBase58();

async function invoke(readiness) {
  let response;
  const route = createV3BuybackRoutes({
    body: async () => ({}),
    store: {read: async () => ({v3Settlements:{}})},
    solanaCluster:'devnet', solanaRpcUrl:'http://unused.invalid',
    v3AuthorityKeypair:() => ({publicKey:authority}),
    respond:(_res,status,value) => {response={status,value};},
    env:{FUNDED_V3_BUYBACK_ENABLED:'true',
      FUNDED_V3_FEE_ROUTER_PROGRAM_ID:programId,
      FUNDED_V3_PROGRAM_DATA_SHA256:'a'.repeat(64),
      FUNDED_V3_BUYBACK_LOOKUP_TABLE:'lookup'},
    connectionFactory:() => ({}), originAllowed:() => true,
    readDashboard:async () => ({unindexedStatus:'verified',unindexedVaults:[{
      mint,status:'verified',creator:authority.toBase58(),
      initialAuthority:authority.toBase58(),address:authority.toBase58(),
    }]}),
    verifyReadiness:async () => readiness,
  });
  const handled=await route({method:'POST'}, {},
    new URL(`http://localhost/api/tokens/${mint}/v3-buyback/onchain`));
  assert.equal(handled,true);
  return response;
}

test('buyback reports unavailable RPC verification as retryable',async () => {
  const response=await invoke({ready:false,status:503});
  assert.equal(response.status,503);
  assert.match(response.value.error,/RPC could not verify/);
});

test('buyback keeps a verified policy mismatch blocked',async () => {
  const response=await invoke({ready:false,status:409});
  assert.equal(response.status,409);
  assert.match(response.value.error,/not verified/);
});
