// Linux-only entry called with per-component mounts and JSON on stdin.
import assert from 'node:assert/strict';
import { readFileSync, existsSync } from 'node:fs';
import { networkInterfaces } from 'node:os';
import { Connection } from '@solana/web3.js';
import { loadDevnetGenerationPolicy, devnetGenerationDigests, assertDevnetGenerationEffectiveConfig } from '../../server/devnet-generation-policy.mjs';
import { provisionDevnetGenerationOperator } from '../../server/devnet-generation-operator.mjs';
import { initializeDevnetGeneration, requireDevnetGenerationAdmission } from '../../server/devnet-generation-admission.mjs';
import { initializeCustodyResidentRuntime } from '../../server/custody-resident-bootstrap.mjs';
import { requireDevnetGenerationCustodyResident } from '../../server/devnet-generation-custody.mjs';
import { initializeDevnetGenerationPriceResident } from '../../server/devnet-generation-price.mjs';
import { createPostgresStore } from '../../server/postgres-store.mjs';
import { createAutomaticRewardStore } from '../../server/automatic-reward-store.mjs';
import { createAppWalletReferralAuth } from '../../server/app-wallet-referral-auth.mjs';
import { createAppCustodyRuntime } from '../../server/app-custody-runtime.mjs';
import { pumpKeeperPolicy } from '../../server/custody-native-pump-collection-adapter.mjs';
import { readCustodyPolicyFile, readCustodyLaunchServicePolicy } from '../../server/custody-launch-service-quote.mjs';
import { createStandardLaunchIntake } from '../../server/custody-launch-intake.mjs';
import { readCustodyResidentToken } from '../../server/custody-resident-token.mjs';
import { checkApplication } from './http.mjs';
import { startReplay } from './chain.mjs';

async function bootstrap(name, env, policy) {
  if (name === 'operator') {
    const result = await provisionDevnetGenerationOperator({env});
    assert.deepEqual(await provisionDevnetGenerationOperator({env}),result);
    return result;
  }
  if (name === 'primary') {
    const runtime = await initializeCustodyResidentRuntime({env});
    try {
      const owner = runtime.custodyResident;
      const actual = requireDevnetGenerationCustodyResident(owner);
      const {context} = requireDevnetGenerationAdmission(actual.generation);
      const service = readCustodyLaunchServicePolicy(context);
      assert(service.standardAgency?.revision);
      const keeper = readCustodyPolicyFile(env.FUNDED_CUSTODY_KEEPER_POLICY_FILE,env.FUNDED_CUSTODY_KEEPER_POLICY_SHA256);
      assert.deepEqual(keeper,pumpKeeperPolicy(policy.generation,devnetGenerationDigests(policy)));
      const intake = createStandardLaunchIntake({custodyResident:owner});
      try {
        await assert.rejects(intake.request('config',{}),/No pinned resident key reference/);
      } finally { intake.stop(); await intake.drain(); }
      await owner.assertCurrent();
      return owner.publicDescriptor();
    } finally { await runtime.close(); }
  }
  if (name === 'price') {
    assert(!existsSync(env.PRICE_SIGNER_KEY_FILE));
    const owner = await initializeDevnetGenerationPriceResident({env});
    try { await owner.assertCurrent(); return owner.publicDescriptor(); }
    finally { await owner.close(); }
  }
  if (name === 'http') return checkApplication(env);
  assert.equal(name,'app');
  assert.throws(() => assertDevnetGenerationEffectiveConfig(policy,{...env,FUNDED_BUILD_ID:'0'.repeat(40)}));
  const store = createPostgresStore(env.DATABASE_URL,{policy,env});
  try {
    await store.health();
    const rewardStore = createAutomaticRewardStore(env.AUTOMATIC_REWARD_STORE_PATH);
    const generation = await initializeDevnetGeneration({policy,env,store,rewardStore,
      connection:new Connection(env.SOLANA_RPC_URL,'finalized')});
    await generation.assertReleaseCurrent();
    const identity = createAppWalletReferralAuth({store,generation,policy,env});
    assert(identity.walletReferralClient);
    const app = createAppCustodyRuntime({store,generation,...identity,body:assert.fail,respond:assert.fail});
    try {
      assert(app.publicPost('/api/custody/reward-vault/recover'));
      assert(!app.publicPost('/api/custody/unsupported'));
    } finally {
      app.stop();
      await app.drain();
      identity.walletReferralClient.stop();
      await identity.walletReferralClient.drain();
    }
    return generation.publicDescriptor();
  } finally { await store.close(); }
}

async function main() {
  assert(process.platform === 'linux' && process.geteuid() === 0);
  assert.deepEqual(Object.keys(networkInterfaces()),['lo']);
  const {name,env} = JSON.parse(readFileSync(0,'utf8'));
  const snapshot = JSON.parse(readFileSync('/capture/snapshot.json','utf8'));
  const policy = await loadDevnetGenerationPolicy({env});
  assert(policy.generation.generationId.startsWith('local-qa-'));
  assert.equal(env.SOLANA_RPC_URL,'http://127.0.0.1:18891');
  if (env.FUNDED_SIGNER_TOKEN_FILE) assert.equal(readCustodyResidentToken(env).length,64);
  const rpc = await startReplay(snapshot);
  try {
    const result = await bootstrap(name,env,policy), digests = devnetGenerationDigests(policy);
    rpc.assertValid();
    assert.equal(result.generationIdentityDigest,digests.generationIdentityDigest);
    assert.equal(result.runtimeReleaseDigest,digests.runtimeReleaseDigest);
    assert.equal(result.financialAdmission,false);
    assert.equal(result.transportAllowed,false);
    if (!['app','http'].includes(name)) assert.equal(result.signingAllowed,false);
    console.log(JSON.stringify({component:name, ...digests, reads:rpc.counts}));
  } finally { rpc.close(); }
}

main().catch(error => {
  // Do not serialize connection diagnostics, credential values or policy data.
  const code = /^[A-Z0-9_]+$/.test(error?.code) ? error.code : 'REFUSED';
  const frame = error?.stack?.match(/(bootstrap|chain|http)\.mjs:(\d+):\d+/);
  const where = frame ? '_' + frame[1].toUpperCase() + '_' + frame[2] : '';
  console.error('Devnet local bootstrap refused (' + code + where + ')');
  process.exitCode = 1;
});
