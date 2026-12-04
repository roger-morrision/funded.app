import assert from 'node:assert/strict';
import test from 'node:test';
import {verifiedRegistryLaunch} from '../coin-detail-model.js';

const hash = 'a'.repeat(64);
const base = {mint: 'MINT', cluster: 'devnet', onchainVerified: true, name: 'Testing 1', symbol: 'TEST1'};
const atomic = {...base, policyAuthorization: {kind: 'atomic-launch-v1', version: 1, intentHash: hash, metadataStatementHash: hash}};

test('atomic Devnet launches without policySignature are Richpad launches', () => {
  assert.equal(verifiedRegistryLaunch([atomic], 'MINT', 'devnet'), atomic);
});

test('legacy signed launches stay verified', () => {
  const legacy = {...base, policySignature: 'sig'};
  assert.equal(verifiedRegistryLaunch([legacy], 'MINT', 'devnet'), legacy);
});

test('launches with no authorization or a malformed one stay external', () => {
  assert.equal(verifiedRegistryLaunch([base], 'MINT', 'devnet'), null);
  const bad = {...atomic, policyAuthorization: {...atomic.policyAuthorization, intentHash: 'zz'}};
  assert.equal(verifiedRegistryLaunch([bad], 'MINT', 'devnet'), null);
});

test('atomic authorization does not verify a Mainnet record', () => {
  assert.equal(verifiedRegistryLaunch([{...atomic, cluster: 'mainnet-beta'}], 'MINT', 'mainnet-beta'), null);
});
