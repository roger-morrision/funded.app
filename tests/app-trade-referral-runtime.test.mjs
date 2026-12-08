import test from 'node:test';
import assert from 'node:assert/strict';
import { Keypair } from '@solana/web3.js';
import { APPROVED_PROTOCOL_FEE_SPLIT } from '../distribution-policy.js';
import { createAppTradeReferralRuntime } from '../server/app-trade-referral-runtime.mjs';
import { createAdminWithdrawals } from '../server/admin-withdrawals.mjs';
import { SOLANA_GENESIS } from '../solana-network.js';

const signer = Keypair.generate(), treasury = Keypair.generate().publicKey.toBase58();
const state = { adminSettings: { protocolFeePolicy: { split: APPROVED_PROTOCOL_FEE_SPLIT, revision: 1 } } };
const store = { read: async () => structuredClone(state), update: async fn => fn(state) };
const options = { store, solanaCluster: 'devnet', solanaRpcUrl: 'http://localhost.invalid', referralPayoutKeypair: () => signer,
  env: { FUNDED_APP_TRADE_REFERRALS_ENABLED: 'true', FUNDED_TRADE_FEE_OWNER: treasury, FUNDED_API_ONLY: 'true' },
  body: async () => ({}), respond() {}, referralSession: async () => null, clientKey: () => 'test' };

test('enabled runtime exposes exact published policy and reserves the referral pool from admin withdrawals', async () => {
  const runtime = createAppTradeReferralRuntime(options);
  const config = await runtime.configuration();
  assert.equal(config.enabled, true); assert.equal(config.ready, true);
  assert.deepEqual(config.policy.levelUnits, ['60000', '25000', '15000']);
  assert.equal(config.referralVault, String(signer.publicKey)); assert.equal(config.policyRevision, 1);
  assert.deepEqual(await runtime.protectedSources(), [String(signer.publicKey)]);
});

test('disabled/Mainnet runtimes do not acquire a payout capability or enable new writes', async () => {
  let loads = 0;
  const runtime = createAppTradeReferralRuntime({ ...options, solanaCluster: 'mainnet-beta', env: {}, referralPayoutKeypair: () => { loads++; return signer; } });
  assert.equal((await runtime.configuration()).enabled, false); runtime.start();
  assert.deepEqual(await runtime.protectedSources(), []); assert.equal(loads, 0);
  assert.throws(() => createAppTradeReferralRuntime({ ...options, solanaCluster: 'mainnet-beta' }), /Devnet/);
});

test('an enabled runtime with unavailable signer fails closed rather than silently routing all fees to treasury', async () => {
  const runtime = createAppTradeReferralRuntime({ ...options, referralPayoutKeypair: () => null });
  const config = await runtime.configuration();
  assert.equal(config.enabled, true); assert.equal(config.ready, false);
});

test('admin withdrawal cannot draw on the active referral commission pool', async () => {
  let response;
  const handle = createAdminWithdrawals({ store, env: {}, connection: () => ({ getGenesisHash: async () => SOLANA_GENESIS.devnet }),
    roles: () => [{ address: String(signer.publicKey), withdrawable: true }], signerFor: () => signer,
    protectedSources: () => [String(signer.publicKey)], solanaCluster: 'devnet' });
  await handle({ method: 'GET' }, {}, new URL(`http://local/api/admin/withdrawals/maximum?source=${signer.publicKey}`), {
    session: { wallet: treasury }, sessionId: 'test', body: async () => ({}), json: (_res, status, data) => { response = { status, data }; return true; },
  });
  assert.equal(response.status, 409); assert.match(response.data.error, /reserved|commission/i);
});

test('disabling quotes or rotating the signer does not unlock existing or potentially landed fee pools', async () => {
  const oldPool = Keypair.generate().publicKey.toBase58();
  const saved = { ...state, appTradeReferralQuotes: { old: { cluster: 'devnet', upline: [treasury], referralVault: oldPool } } };
  const runtime = createAppTradeReferralRuntime({ ...options, store: { ...store, read: async () => saved },
    env: { ...options.env, FUNDED_APP_TRADE_REFERRALS_ENABLED: 'false' } });
  assert.equal((await runtime.configuration()).enabled, false);
  assert.equal((await runtime.configuration()).claimsEnabled, true);
  assert.deepEqual(await runtime.protectedSources(), [oldPool]);
});

test('quote rollback retains authenticated claim and receipt recovery routes', async () => {
  let status;
  const runtime = createAppTradeReferralRuntime({ ...options, env: { ...options.env, FUNDED_APP_TRADE_REFERRALS_ENABLED: 'false' },
    respond: (_res, value) => { status = value; } });
  const res = { setHeader() {} };
  await runtime.handle({ method: 'GET', headers: {} }, res, new URL(`http://local/api/trade-referrals/claims?wallet=${treasury}`));
  assert.equal(status, 401, 'Existing claims keep their owner-authenticated route during rollback.');
  await runtime.handle({ method: 'POST', headers: {} }, res, new URL('http://local/api/trade-referrals/quote'));
  assert.equal(status, 503, 'Rollback must stop issuing new quotes.');
});
