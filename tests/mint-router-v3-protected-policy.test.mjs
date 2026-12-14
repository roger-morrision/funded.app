import test from 'node:test';
import assert from 'node:assert/strict';
import { Keypair, PublicKey } from '@solana/web3.js';
import { deriveMintPolicyV3, verifyMintPolicyV3Account } from '../mint-router-v3.js';
import { advanceCeiling, allocateIncrement } from '../allocation-remainder.js';
import deployedPolicy from './fixtures/devnet-mint-policy-405.json' with { type: 'json' };

const MINT_FEE_POLICY_V3_DISCRIMINATOR = Buffer.from('25d0c7eca736c38f', 'hex');
const programId = Keypair.generate().publicKey.toBase58();
const mint = Keypair.generate().publicKey;
const creator = Keypair.generate().publicKey;
const initialAuthority = Keypair.generate().publicKey;
const identity = deriveMintPolicyV3(programId, mint);
const PROTOCOL_UNITS = [1_600_000, 150_000, 100_000, 80_000, 40_000, 30_000];
const DIRECTED_UNITS = [4_000_000, 3_000_000, 1_000_000];

function basePolicy({ paid, withdrawn }) {
  const data = Buffer.alloc(249);
  MINT_FEE_POLICY_V3_DISCRIMINATOR.copy(data, 0);
  mint.toBuffer().copy(data, 8);
  creator.toBuffer().copy(data, 40);
  initialAuthority.toBuffer().copy(data, 72);
  PROTOCOL_UNITS.forEach((units, index) => data.writeUInt32LE(units, 104 + index * 4));
  data.writeBigUInt64LE(paid.reduce((sum, value) => sum + value, 0n), 128);
  paid.forEach((value, index) => data.writeBigUInt64LE(value, 136 + index * 8));
  withdrawn.forEach((value, index) => data.writeBigUInt64LE(value, 192 + index * 8));
  data[248] = identity.bump;
  return data;
}

function withDirectedExtension(base, { directedReleased, modern, ceiling, remainder, poolBase }) {
  const data = Buffer.concat([base, Buffer.alloc(modern ? 100 : 44)]);
  const offset = base.length;
  Buffer.from('FNDPROT1', 'ascii').copy(data, offset);
  DIRECTED_UNITS.forEach((units, index) => data.writeUInt32LE(units, offset + 8 + index * 4));
  directedReleased.forEach((value, index) => data.writeBigUInt64LE(value, offset + 20 + index * 8));
  if (modern) {
    ceiling.forEach((value, index) => data.writeBigUInt64LE(value, offset + 44 + index * 8));
    remainder.forEach((value, index) => data.writeBigUInt64LE(value, offset + 68 + index * 8));
    data.writeBigUInt64LE(poolBase, offset + 92);
  }
  return data;
}

const boundaryTargets = pool => {
  let cumulative = 0n, prior = 0n;
  return DIRECTED_UNITS.map(units => {
    cumulative += BigInt(units);
    const boundary = pool * cumulative / 8_000_000n;
    const target = boundary - prior;
    prior = boundary;
    return target;
  });
};

const connectionFor = data => ({ getAccountInfo: async () => ({ owner: new PublicKey(programId), executable: false, data }) });
const verify = data => verifyMintPolicyV3Account({ connection: connectionFor(data), programId, mint, creator, initialAuthority });

function currentPolicy(protectedPolicy = false, settled = 11n) {
  const allocation = allocateIncrement(settled, [8_000_000, ...PROTOCOL_UNITS], 10_000_000, Array(7).fill(0n));
  const operationsSpent = allocation.increments[1] > 0n ? 1n : 0n;
  const data = Buffer.concat([basePolicy({ paid: allocation.increments, withdrawn: [0n, operationsSpent, 0n, 0n, 0n, 0n, 0n] }), Buffer.alloc(72)]);
  data.writeBigUInt64LE(settled, 128);
  allocation.remainder.forEach((value, index) => data.writeBigUInt64LE(value, 249 + index * 8));
  // A subsequently lowered cap can legitimately be below prior automated spending.
  data.writeBigUInt64LE(0n, 305);
  data.writeBigUInt64LE(operationsSpent, 313);
  if (!protectedPolicy) return data;
  const directed = advanceCeiling(allocation.increments[0], DIRECTED_UNITS, 8_000_000,
    { poolBase: 0n, remainder: [0n, 0n, 0n], ceiling: [0n, 0n, 0n] });
  return withDirectedExtension(data, { directedReleased: [0n, 0n, 0n], modern: true, ...directed });
}

test('the finalized deployed 405-byte protected policy verifies its creator shares', async () => {
  const data = Buffer.from(deployedPolicy.dataBase64, 'base64');
  const result = await verifyMintPolicyV3Account({ ...deployedPolicy,
    connection: { getAccountInfo: async () => ({ owner: new PublicKey(deployedPolicy.programId), data }) } });
  assert.equal(result.verified, true);
  assert.equal(result.protectedPolicy, true);
  assert.deepEqual(result.directedUnits, [5_000_000, 3_000_000, 0]);
  assert.deepEqual(result.settlementRemainder, Array(7).fill(0n));
  assert.equal(result.allocationModel, 'carry');
  assert.equal(result.operationsAutomationCap, null);
  assert.equal(result.operationsAutomationWithdrawn, null);
});

for (const protectedPolicy of [false, true]) {
  const withoutOperationsCounters = amount => {
    const data = currentPolicy(protectedPolicy, amount);
    return Buffer.concat([data.subarray(0, 305), data.subarray(321)]);
  };
  test(`${protectedPolicy ? 405 : 305}-byte policy preserves fractional settlement accounting without operations counters`, async () => {
    for (const amount of [0n, 1n, 11n]) {
      const result = await verify(withoutOperationsCounters(amount));
      assert.equal(result.verified, true);
      assert.equal(result.protectedPolicy, protectedPolicy);
      assert.equal(result.settledLamports, amount);
      assert.equal(result.settlementRemainder.length, 7);
      assert.equal(result.allocationModel, 'carry');
      assert.equal(result.operationsAutomationCap, null);
      assert.equal(result.operationsAutomationWithdrawn, null);
    }
  });
  test(`${protectedPolicy ? 405 : 305}-byte policy rejects altered settlement and beneficiary accounting`, async () => {
    const mutations = [data => data.writeBigUInt64LE(10_000_000n, 249),
      data => data.writeBigUInt64LE(100n, 192), data => { data[248] ^= 1; }];
    if (protectedPolicy) mutations.push(data => { data[305] ^= 1; },
      data => data.writeBigUInt64LE(1n, 325), data => data.writeBigUInt64LE(1n, 349));
    for (const mutate of mutations) {
      const data = withoutOperationsCounters(11n); mutate(data);
      assert.equal((await verify(data)).verified, false);
    }
  });
}

for (const protectedPolicy of [false, true]) {
  test(`current ${protectedPolicy ? 421 : 321}-byte policy preserves carried settlement and operations accounting`, async () => {
    const data = currentPolicy(protectedPolicy), result = await verify(data);
    assert.equal(result.verified, true);
    assert.equal(result.protectedPolicy, protectedPolicy);
    assert.equal(result.settledLamports, 11n);
    assert.equal(result.paidLamports.reduce((sum, value) => sum + value, 0n), 9n);
    assert.equal(result.operationsAutomationCap, 0n);
    assert.equal(result.operationsAutomationWithdrawn, 1n);
    assert.equal(result.settlementRemainder.length, 7);
    assert.equal(result.allocationModel, 'carry');
  });
  test(`current ${protectedPolicy ? 421 : 321}-byte policy accepts initialization and one-lamport carried dust`, async () => {
    for (const amount of [0n, 1n]) {
      const result = await verify(currentPolicy(protectedPolicy, amount));
      assert.equal(result.verified, true);
      assert.equal(result.settledLamports, amount);
      assert.equal(result.paidLamports.reduce((sum, value) => sum + value, 0n), 0n);
    }
  });
}

test('current policy rejects corrupted carry, operations counter, directed tail and unsupported lengths', async () => {
  for (const mutate of [
    data => data.writeBigUInt64LE(10_000_000n, 249),
    data => data.writeBigUInt64LE(1n, 249),
    data => data.writeBigUInt64LE(2n, 313),
    data => data.fill(0, 321, 329),
    data => data.writeBigUInt64LE(99n, 365),
  ]) {
    const data = currentPolicy(true); mutate(data);
    assert.equal((await verify(data)).verified, false);
  }
  for (const length of [320, 322, 420, 422]) {
    const data = Buffer.alloc(length); currentPolicy(true).copy(data);
    assert.equal((await verify(data)).verified, false);
  }
});

test('an unprotected 249-byte policy verifies with no directed shares', async () => {
  const data = basePolicy({ paid: [10n, 0n, 0n, 0n, 0n, 0n, 0n], withdrawn: [0n, 0n, 0n, 0n, 0n, 0n, 0n] });
  const result = await verify(data);
  assert.equal(result.verified, true);
  assert.equal(result.protectedPolicy, false);
  assert.equal(result.directedCeilings, null);
});

test('a 293-byte protected policy verifies against cumulative-boundary targets', async () => {
  const paid = [10_000_000n, 0n, 0n, 0n, 0n, 0n, 0n];
  const targets = boundaryTargets(paid[0]);
  const released = targets.map(target => target - 1n);
  const base = basePolicy({ paid, withdrawn: [released.reduce((sum, value) => sum + value, 0n), 0n, 0n, 0n, 0n, 0n, 0n] });
  const data = withDirectedExtension(base, { directedReleased: released, modern: false });
  const result = await verify(data);
  assert.equal(result.verified, true);
  assert.equal(result.protectedPolicy, true);
  assert.deepEqual(result.directedCeilings, targets);
});

test('a 293-byte protected policy rejects released amounts past the cumulative boundary', async () => {
  const paid = [10_000_000n, 0n, 0n, 0n, 0n, 0n, 0n];
  const targets = boundaryTargets(paid[0]);
  // Same total released as the targets (so the ledger-sum check still passes), but
  // shifted so the first category alone exceeds its own cumulative-boundary share.
  const released = [targets[0] + 1n, targets[1] - 1n, targets[2]];
  const base = basePolicy({ paid, withdrawn: [released.reduce((sum, value) => sum + value, 0n), 0n, 0n, 0n, 0n, 0n, 0n] });
  const data = withDirectedExtension(base, { directedReleased: released, modern: false });
  const result = await verify(data);
  assert.equal(result.verified, false);
  assert.equal(result.reason, 'v3-protected-policy-invalid');
});

test('a 349-byte protected policy verifies against the program carried ceiling', async () => {
  let state = { poolBase: 0n, remainder: [0n, 0n, 0n], ceiling: [0n, 0n, 0n] };
  for (const delta of [1n, 2n, 253_595n]) {
    state = advanceCeiling(state.poolBase + delta, DIRECTED_UNITS, 8_000_000, state);
  }
  const paid = [state.poolBase, 0n, 0n, 0n, 0n, 0n, 0n];
  const released = state.ceiling.map(value => value - 1n);
  const base = basePolicy({ paid, withdrawn: [released.reduce((sum, value) => sum + value, 0n), 0n, 0n, 0n, 0n, 0n, 0n] });
  const data = withDirectedExtension(base, { directedReleased: released, modern: true, ceiling: state.ceiling, remainder: state.remainder, poolBase: state.poolBase });
  const result = await verify(data);
  assert.equal(result.verified, true);
  assert.equal(result.protectedPolicy, true);
  assert.deepEqual(result.directedCeilings, state.ceiling);
});

test('a 349-byte protected policy with an altered carry ceiling is rejected', async () => {
  let state = { poolBase: 0n, remainder: [0n, 0n, 0n], ceiling: [0n, 0n, 0n] };
  state = advanceCeiling(100_000n, DIRECTED_UNITS, 8_000_000, state);
  const paid = [state.poolBase, 0n, 0n, 0n, 0n, 0n, 0n];
  const tamperedCeiling = [state.ceiling[0] + 1_000n, state.ceiling[1], state.ceiling[2]];
  const released = [0n, 0n, 0n];
  const base = basePolicy({ paid, withdrawn: [0n, 0n, 0n, 0n, 0n, 0n, 0n] });
  const data = withDirectedExtension(base, { directedReleased: released, modern: true, ceiling: tamperedCeiling, remainder: state.remainder, poolBase: state.poolBase });
  const result = await verify(data);
  assert.equal(result.verified, false);
  assert.equal(result.reason, 'v3-protected-policy-invalid');
});
