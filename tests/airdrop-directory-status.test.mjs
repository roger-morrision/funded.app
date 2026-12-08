import test from 'node:test';
import assert from 'node:assert/strict';
import { airdropDirectoryStatus } from '../src/features/rewards/directory-status.js';

const MINT = 'So11111111111111111111111111111111111111112';
const NOW = 1_796_600_000;
const reply = reserve => ({ cluster: 'devnet', reserves: [{ mint: MINT, verified: true, ...reserve }] });
const status = (reserves, now = NOW) => airdropDirectoryStatus(reserves, MINT, 'devnet', now);

test('a migrated coin shows its taken snapshot instead of pending eligibility', () => {
  const closed = reply({ status: 'drop-closed', leafCount: 28, claimedBaseUnits: '29999999999991', expiresAt: NOW - 100 });
  assert.equal(status(closed), 'Snapshot taken · 28 wallets · distribution closed');
  const active = reply({ status: 'drop-active', leafCount: 1, claimedBaseUnits: '0', expiresAt: NOW + 3600 });
  assert.equal(status(active), 'Snapshot taken · 1 wallet · automatic delivery');
  const expired = reply({ status: 'drop-active', leafCount: 5, claimedBaseUnits: '0', expiresAt: NOW - 1 });
  assert.equal(status(expired), 'Snapshot taken · 5 wallets · distribution closed');
});

test('a funded coin describes the migration trigger without implying snapshot preparation has begun', () => {
  assert.equal(status(reply({ status: 'funded' })), 'Vault funded · airdrop after migration');
});

test('unfunded or unverifiable vaults are not described as eligible', () => {
  assert.equal(status(reply({ status: 'partial' })), 'Vault funding not verified');
  assert.equal(status(reply({ status: 'funding-unverified', verified: false })), 'Vault funding not verified');
});

test('loading, failed and foreign-cluster replies say so', () => {
  assert.equal(status(null), 'Checking status…');
  assert.equal(status({ status: 'unavailable' }), 'Status unavailable');
  assert.equal(status({ cluster: 'mainnet-beta', reserves: [] }), 'Status unavailable');
  assert.equal(status({ cluster: 'devnet', reserves: [] }), 'Status unavailable');
});
