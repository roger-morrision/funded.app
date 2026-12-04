import assert from 'node:assert/strict';
import test from 'node:test';
import {feeCollectionIntervalMs} from '../scripts/fee-collector-loop.mjs';

test('default window is 1 minute on Devnet and 5 minutes on Mainnet', () => {
  assert.equal(feeCollectionIntervalMs({SOLANA_CLUSTER:'devnet'}), 60_000);
  assert.equal(feeCollectionIntervalMs({SOLANA_CLUSTER:'mainnet-beta'}), 300_000);
});

test('an explicit env value overrides the default', () => {
  assert.equal(feeCollectionIntervalMs({SOLANA_CLUSTER:'devnet',FUNDED_FEE_COLLECTION_MIN_INTERVAL_MS:'0'}), 0);
  assert.equal(feeCollectionIntervalMs({SOLANA_CLUSTER:'mainnet-beta',FUNDED_FEE_COLLECTION_MIN_INTERVAL_MS:'120000'}), 120000);
});
