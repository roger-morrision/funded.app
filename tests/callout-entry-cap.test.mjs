import test from 'node:test';
import assert from 'node:assert/strict';
import {entryCapFromMint, LAUNCH_SUPPLY_RAW} from '../server/callout-purchase.mjs';

// SPL mint layout: authority option (u32) + key, supply u64 @36, decimals @44, initialized @45.
function mint({authority = false, supply = LAUNCH_SUPPLY_RAW, initialized = true} = {}) {
  const data = Buffer.alloc(82);
  data.writeUInt32LE(authority ? 1 : 0, 0);
  data.writeBigUInt64LE(supply, 36);
  data[44] = 6; data[45] = initialized ? 1 : 0;
  return data;
}
const price = 3e-8; // lamports per raw token

test('revoked authority and untouched launch supply give the entry cap', () => {
  assert.equal(entryCapFromMint(mint(), price), price * 1e15 / 1e9);
});

test('a live mint authority keeps entry cap unknown', () => {
  assert.equal(entryCapFromMint(mint({authority: true}), price), null);
});

test('burned supply keeps entry cap unknown', () => {
  assert.equal(entryCapFromMint(mint({supply: LAUNCH_SUPPLY_RAW - 1n}), price), null);
});

test('missing price, short data or uninitialized mint keeps entry cap unknown', () => {
  assert.equal(entryCapFromMint(mint(), 0), null);
  assert.equal(entryCapFromMint(mint(), NaN), null);
  assert.equal(entryCapFromMint(Buffer.alloc(45), price), null);
  assert.equal(entryCapFromMint(null, price), null);
  assert.equal(entryCapFromMint(mint({initialized: false}), price), null);
});
