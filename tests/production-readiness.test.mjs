import test from 'node:test';
import assert from 'node:assert/strict';
import {mkdtempSync, writeFileSync, rmSync} from 'node:fs';
import {tmpdir} from 'node:os';
import {join} from 'node:path';
import {buildProductionReadiness} from '../production-readiness.js';
import {loadServerEnvironment} from '../server/environment.mjs';

const configured = overrides => ({
  SOLANA_CLUSTER:'devnet', VITE_SOLANA_CLUSTER:'devnet',
  SOLANA_RPC_URL:'http://rpc-gateway:8899',
  FUNDED_RPC_GATEWAY_ENABLED:'true', FUNDED_RPC_GATEWAY_URL:'http://rpc-gateway:8899',
  FUNDED_FEE_ROUTER_PROGRAM_ID:'11111111111111111111111111111111',
  FUNDED_REWARD_PROGRAM_ID:'11111111111111111111111111111111',
  FUNDED_COMMUNITY_VAULT_PROGRAM_ID:'11111111111111111111111111111111',
  SOLANA_KEEPER_CONFIGURED:'true', SOLANA_KEEPER_SECRET_KEY:'fixture-keeper',
  DATABASE_URL:'postgres://fixture/database', X_ATTESTATION_SECRET:'fixture-attestation',
  ...overrides,
});
const check = (report, id) => report.checks.find(item => item.id === id);

test('Devnet gateway and default Pump configuration do not appear as missing dependencies', () => {
  const report = buildProductionReadiness(configured());
  assert.equal(check(report, 'productionRpc').configured, true);
  assert.equal(check(report, 'marketProvider').configured, true);
  assert.deepEqual(report.missing, []);
  assert.equal(report.configurationComplete, true);
  assert.equal(report.ready, false);
  assert.equal(report.scope, 'configuration-only');
  assert.equal(report.verification, 'unavailable');
  assert(report.checks.every(item => item.ready === false && item.status === 'configured-unverified'));
});

test('readiness recognizes provider credentials hydrated by the actual Devnet environment loader', t => {
  const directory = mkdtempSync(join(tmpdir(), 'funded-readiness-'));
  t.after(() => rmSync(directory, {recursive:true, force:true}));
  const rpcPath = join(directory, 'rpc');
  const birdeyePath = join(directory, 'birdeye');
  writeFileSync(rpcPath, 'https://devnet.example.com/fixture-rpc-token\n');
  writeFileSync(birdeyePath, 'fixture-provider-token\n');
  const env = {SOLANA_CLUSTER:'devnet', SOLANA_RPC_URL_FILE:rpcPath, BIRDEYE_API_KEY_FILE:birdeyePath};
  assert.equal(check(buildProductionReadiness(env), 'productionRpc').configured, false);
  loadServerEnvironment({env, cwd:directory});
  const report = buildProductionReadiness(env);
  assert.equal(check(report, 'productionRpc').configured, true);
  assert.equal(check(report, 'marketProvider').configured, true);
  assert.equal(report.ready, false);
  assert(!JSON.stringify(report).includes('fixture-rpc-token'));
  assert(!JSON.stringify(report).includes('fixture-provider-token'));
});

test('default and explicit Pump endpoints configure the market provider without a Birdeye key', () => {
  for (const env of [{}, {PUMP_API_URL:'https://frontend-api-v3.pump.fun'}]) {
    const report = buildProductionReadiness(env);
    assert.equal(check(report, 'marketProvider').configured, true);
    assert.equal(check(report, 'marketProvider').ready, false);
  }
});

test('Devnet gateway exception requires the enabled gateway to match the configured RPC', () => {
  for (const overrides of [
    {FUNDED_RPC_GATEWAY_ENABLED:'false'},
    {FUNDED_RPC_GATEWAY_URL:undefined},
    {FUNDED_RPC_GATEWAY_URL:'http://another-gateway:8899'},
    {SOLANA_RPC_URL:'https://api.mainnet-beta.solana.com'},
    {SOLANA_RPC_URL:'https://api.testnet.solana.com'},
    {VITE_SOLANA_CLUSTER:'mainnet-beta'},
  ]) assert.equal(check(buildProductionReadiness(configured(overrides)), 'productionRpc').configured, false);
});

test('direct Devnet HTTPS RPC does not depend on gateway configuration', () => {
  const report = buildProductionReadiness(configured({SOLANA_RPC_URL:'https://devnet.example.com',
    FUNDED_RPC_GATEWAY_URL:'not-a-url'}));
  assert.equal(check(report, 'productionRpc').configured, true);
});

test('Mainnet keeps strict RPC configuration constraints and never authorizes activation', () => {
  for (const [rpc, expected] of [
    ['https://api.mainnet-beta.solana.com', true],
    ['http://rpc-gateway:8899', false],
    ['http://mainnet.example.com', false],
    ['https://api.devnet.solana.com', false],
    ['https://api.testnet.solana.com', false],
    ['https://localhost', false],
    ['https://127.0.0.1', false],
    ['https://[::1]', false],
  ]) {
    const report = buildProductionReadiness(configured({SOLANA_CLUSTER:'mainnet-beta',
      VITE_SOLANA_CLUSTER:'mainnet-beta', SOLANA_RPC_URL:rpc}));
    assert.equal(check(report, 'productionRpc').configured, expected, rpc);
    assert.equal(report.ready, false);
    assert.equal(report.status, 'blocked');
    assert.equal(report.scope, 'configuration-only');
  }
});

test('invalid Pump configuration still requires a usable provider credential', () => {
  for (const pump of ['not-a-url', 'https://PLACEHOLDER.invalid', 'file:///tmp/pump']) {
    assert.equal(check(buildProductionReadiness({PUMP_API_URL:pump}), 'marketProvider').configured, false);
    assert.equal(check(buildProductionReadiness({PUMP_API_URL:pump, BIRDEYE_API_KEY:'fixture-provider-token'}), 'marketProvider').configured, true);
  }
});
