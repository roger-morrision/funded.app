import assert from 'node:assert/strict';
import { spawnSync } from 'node:child_process';
import { fileURLToPath } from 'node:url';
import { test } from 'node:test';

const checker = fileURLToPath(new URL('../../scripts/check-production-ready.mjs', import.meta.url));

function check(overrides = {}) {
  return spawnSync(process.execPath, [checker], {
    encoding: 'utf8',
    env: {
      ...process.env,
      NODE_ENV: 'production',
      VITE_SOLANA_CLUSTER: 'devnet',
      VITE_API_BASE_URL: '/',
      VITE_ALLOW_MAINNET: 'false',
      VITE_DEV_MODE: 'false',
      ...overrides,
    },
  });
}

test('production browser environment check runs and reports its limited scope', () => {
  const result = check();
  assert.equal(result.status, 0, result.stderr);
  assert.match(result.stdout, /Production browser environment validation passed/);
});

test('production browser environment check rejects development mode', () => {
  const result = check({ NODE_ENV: 'development' });
  assert.equal(result.status, 1);
  assert.match(result.stderr, /NODE_ENV must be production/);
});

test('production browser environment check rejects enabled dev wallet mode', () => {
  const result = check({ VITE_DEV_MODE: 'true' });
  assert.equal(result.status, 1);
  assert.match(result.stderr, /Production builds cannot enable VITE_DEV_MODE/);
});

test('production browser environment check requires an explicit cluster', () => {
  const result = check({ VITE_SOLANA_CLUSTER: '' });
  assert.equal(result.status, 1);
  assert.match(result.stderr, /Missing required environment variables: VITE_SOLANA_CLUSTER/);
});
