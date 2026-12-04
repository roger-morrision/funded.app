import assert from 'node:assert/strict';
import { readFileSync } from 'node:fs';
import test from 'node:test';

// F-11: a plain `anchor deploy` from the router workspace must never target a
// public cluster with the legacy feature-less program ID.
const toml = readFileSync(new URL('../contracts/funded-fee-router/Anchor.toml', import.meta.url), 'utf8');
const active = toml.split(/\r?\n/).filter(line => !line.trim().startsWith('#')).join('\n');

test('Anchor.toml declares no Devnet or Mainnet program entries', () => {
  assert.doesNotMatch(active, /\[programs\.(devnet|mainnet|testnet)\]/);
});

test('Anchor.toml provider stays on localnet', () => {
  assert.match(active, /\[provider\][^[]*cluster\s*=\s*"localnet"/);
});
