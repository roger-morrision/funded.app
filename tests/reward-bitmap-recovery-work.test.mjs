import test from 'node:test';
import assert from 'node:assert/strict';
import { bitmapPayoutFixture } from './readiness/reward-bitmap-fixture.mjs';
import { payRewardSchedule } from '../server/reward-schedule-payments.mjs';
import { recoverSavedRewardPayouts } from '../server/reward-payout-recovery.mjs';

const copy = value => JSON.parse(JSON.stringify(value));
const originalRows = row => Object.values(row.bitmapPayoutAttempts).map(attempt => ({
  signature: attempt.signature, messageHash: attempt.messageHash,
  transactionBase64: attempt.transactionBase64, leaves: attempt.leaves,
}));
function restoredStore(seed) {
  let state;
  const counts = { reads: 0, transactions: 0, jsonBytes: 0 };
  const clone = value => { const text = JSON.stringify(value); counts.jsonBytes += Buffer.byteLength(text); return JSON.parse(text); };
  state = clone(seed);
  return { counts, read: async () => { counts.reads++; return clone(state); },
    readSchedule: async id => { counts.reads++; return clone(state.schedules[id]); },
    transaction: async change => { counts.transactions++; const draft = clone(state); const result = await change(draft); state = clone(draft); return result; } };
}
async function accepted(count) {
  const f = bitmapPayoutFixture({ count }); f.plan.kind = 'holder';
  f.transportFailure = true; f.proofAvailable = false;
  for (let offset = 0; offset < count; offset += 32)
    await payRewardSchedule({ store: f.store, chain: f.chain(), plan: copy(f.state().schedules[f.plan.id]), batch: true });
  assert.equal(Object.values(f.state().schedules[f.plan.id].bitmapPayoutAttempts).flatMap(row => row.leaves).length, count);
  assert.equal(Object.values(f.state().schedules[f.plan.id].payments).filter(row => row.status === 'paid').length, 0);
  return f;
}

test('32 accepted bitmap recipients recover each retained original once without new signing or transport', async t => {
  const f = await accepted(32), row = f.state().schedules[f.plan.id], originals = copy(originalRows(row));
  // Five-level Merkle proofs force this fixture's four-member candidates to
  // split into sixteen two-member wires under the unchanged 1,200-byte cap.
  assert.equal(originals.length, 16);
  assert(originals.every(original => f.payoutTransactions.has(original.signature)));
  const seed = await f.store.read(), store = restoredStore(seed), chain = f.chain();
  const before = { sends: f.sends, signs: f.signingCalls, blockhashes: f.latestCalls };
  let singleCalls = 0, groupCalls = 0, proofReads = 0;
  const single = chain.submitLeaf.bind(chain), group = chain.submitLeaves.bind(chain), proof = f.connection.getTransaction.bind(f.connection);
  chain.submitLeaf = async (...args) => { singleCalls++; return single(...args); };
  chain.submitLeaves = async (plan, leaves, options) => {
    groupCalls++; assert.equal(options.recoveryOnly, true); assert(leaves.length > 0 && leaves.length <= 4);
    return group(plan, leaves, options);
  };
  f.connection.getTransaction = async (...args) => { proofReads++; return proof(...args); };
  f.proofAvailable = true; f.transportFailure = false;
  await recoverSavedRewardPayouts({ store, chain });
  const recovered = (await store.read()).schedules[f.plan.id];
  assert.equal(proofReads, 16, 'each original needs one fresh native proof, shared only by its selected siblings');
  assert.equal(groupCalls, 16);
  assert.equal(singleCalls, 0);
  assert.equal(Object.values(recovered.payments).filter(payment => payment.status === 'paid' && payment.payoutTransactionVerified).length, 32);
  assert.deepEqual(originalRows(recovered), originals);
  assert.deepEqual({ sends: f.sends, signs: f.signingCalls, blockhashes: f.latestCalls }, before);
  const groupedCounts = { ...store.counts };
  t.diagnostic(JSON.stringify({ scope: '32-synthetic-recipients-only', originals: 16, proofReads, groupCalls, singleCalls,
    ledgerTransactions: store.counts.transactions, fixtureJsonBytes: store.counts.jsonBytes, authenticCohort: false, thousandHolderQualification: false }));
  const payments = copy(recovered.payments);
  await recoverSavedRewardPayouts({ store, chain });
  assert.equal(proofReads, 32, 'a later observation must still obtain fresh native proofs, without a new proof cache');
  assert.deepEqual((await store.read()).schedules[f.plan.id].payments, payments);
  assert.deepEqual({ sends: f.sends, signs: f.signingCalls, blockhashes: f.latestCalls }, before);
  // Identical accepted seed and bank, with only the optional grouped recovery
  // API absent. This preserves and measures the existing per-leaf fallback.
  const fallbackStore = restoredStore(seed), fallback = f.chain(), priorReads = proofReads;
  fallback.submitLeaves = undefined;
  await recoverSavedRewardPayouts({ store: fallbackStore, chain: fallback });
  assert.equal(proofReads - priorReads, 32);
  assert.equal(fallbackStore.counts.transactions, 36);
  assert.equal(groupedCounts.transactions, 20);
  const fallbackRow = (await fallbackStore.read()).schedules[f.plan.id];
  assert.equal(Object.values(fallbackRow.payments).filter(payment => payment.status === 'paid' && payment.payoutTransactionVerified).length, 32);
  assert.deepEqual(originalRows(fallbackRow), originals);
  assert.deepEqual({ sends: f.sends, signs: f.signingCalls, blockhashes: f.latestCalls }, before);
  t.diagnostic(JSON.stringify({ scope: 'same-32-recipient-seed-and-synthetic-bank', groupedProofReads: 16, fallbackProofReads: 32,
    groupedLedgerTransactions: groupedCounts.transactions, fallbackLedgerTransactions: fallbackStore.counts.transactions,
    groupedFixtureJsonBytes: groupedCounts.jsonBytes, fallbackFixtureJsonBytes: fallbackStore.counts.jsonBytes }));
});

test('bitmap recovery groups only already-selected members and preserves the 32-leaf fair cursor across 64 retained recipients', async () => {
  const f = await accepted(64), plan = f.state().schedules[f.plan.id];
  const key = leaf => JSON.stringify([plan.id, leaf.index, leaf.recipient]);
  const ordered = [...plan.manifest.leaves].sort((a, b) => key(a) < key(b) ? -1 : key(a) > key(b) ? 1 : 0);
  await f.store.transaction(state => { state.rewardPayoutRecoveryCursor = { version: 1, after: key(ordered[0]) }; });
  const store = restoredStore(await f.store.read()), chain = f.chain(), groups = [], selected = [];
  const submit = chain.submitLeaves.bind(chain), before = { sends: f.sends, signs: f.signingCalls, blockhashes: f.latestCalls };
  chain.submitLeaves = async (row, leaves, options) => {
    assert.equal(options.recoveryOnly, true); groups.push(leaves.map(leaf => leaf.index)); selected.push(...leaves.map(leaf => leaf.index));
    return submit(row, leaves, options);
  };
  f.proofAvailable = true;
  await recoverSavedRewardPayouts({ store, chain });
  assert.equal(selected.length, 32);
  assert.deepEqual([...selected].sort((a, b) => a - b), ordered.slice(1, 33).map(leaf => leaf.index).sort((a, b) => a - b));
  assert.equal((await store.read()).rewardPayoutRecoveryCursor.after, key(ordered[32]));
  assert(groups.some(group => group.length === 1), 'the cursor deliberately cuts through a retained two-member original');
  selected.length = 0;
  await recoverSavedRewardPayouts({ store, chain });
  assert.equal(selected.length, 32);
  assert.deepEqual([...selected].sort((a, b) => a - b), [...ordered.slice(33), ordered[0]].map(leaf => leaf.index).sort((a, b) => a - b));
  const restored = (await store.read()).schedules[plan.id];
  assert.equal(Object.values(restored.payments).filter(payment => payment.status === 'paid' && payment.payoutTransactionVerified).length, 64);
  assert.deepEqual(originalRows(restored), originalRows(plan));
  assert.deepEqual({ sends: f.sends, signs: f.signingCalls, blockhashes: f.latestCalls }, before);
});

test('an unavailable bitmap original leaves its whole group pending while independent selected originals recover', async () => {
  const f = await accepted(8), plan = f.state().schedules[f.plan.id], originals = copy(originalRows(plan));
  const unavailable = originals[0], store = restoredStore(await f.store.read()), chain = f.chain();
  const read = f.connection.getTransaction.bind(f.connection), before = { sends: f.sends, signs: f.signingCalls, blockhashes: f.latestCalls };
  f.proofAvailable = true;
  f.connection.getTransaction = async (signature, ...args) => signature === unavailable.signature ? null : read(signature, ...args);
  await recoverSavedRewardPayouts({ store, chain });
  const partial = (await store.read()).schedules[plan.id];
  for (const leaf of unavailable.leaves) assert.notEqual(partial.payments[leaf.recipient]?.status, 'paid');
  for (const original of originals.slice(1)) for (const leaf of original.leaves) assert.equal(partial.payments[leaf.recipient].payoutTransactionVerified, true);
  assert.deepEqual(originalRows(partial), originals);
  f.connection.getTransaction = read;
  await recoverSavedRewardPayouts({ store, chain });
  const complete = (await store.read()).schedules[plan.id];
  assert.equal(Object.values(complete.payments).filter(payment => payment.status === 'paid' && payment.payoutTransactionVerified).length, 8);
  assert.deepEqual(originalRows(complete), originals);
  assert.deepEqual({ sends: f.sends, signs: f.signingCalls, blockhashes: f.latestCalls }, before);
});

test('an inconsistent bitmap sibling is never skipped or treated as a completed group', async () => {
  const f = await accepted(8), plan = f.state().schedules[f.plan.id], originals = copy(originalRows(plan));
  const damaged = originals[0], missing = damaged.leaves[0].recipient;
  await f.store.transaction(state => { state.schedules[plan.id].payoutAttempts[missing].signature = 'different-original'; });
  const store = restoredStore(await f.store.read()), before = { sends: f.sends, signs: f.signingCalls, blockhashes: f.latestCalls };
  f.proofAvailable = true;
  await recoverSavedRewardPayouts({ store, chain: f.chain() });
  const restored = (await store.read()).schedules[plan.id];
  for (const leaf of damaged.leaves) assert.notEqual(restored.payments[leaf.recipient]?.status, 'paid');
  assert.equal(restored.payoutAttempts[missing].signature, 'different-original');
  for (const original of originals.slice(1)) for (const leaf of original.leaves) assert.equal(restored.payments[leaf.recipient].payoutTransactionVerified, true);
  assert.deepEqual(originalRows(restored), originals);
  assert.deepEqual({ sends: f.sends, signs: f.signingCalls, blockhashes: f.latestCalls }, before);
});

test('a malformed retained bitmap member preserves the existing whole-inventory refusal without aborting the recovery loop', async () => {
  const f = await accepted(8), plan = f.state().schedules[f.plan.id], damaged = Object.values(plan.bitmapPayoutAttempts)[0];
  await f.store.transaction(state => { state.schedules[plan.id].bitmapPayoutAttempts[damaged.messageHash].leaves[0] = null; });
  const store = restoredStore(await f.store.read()), original = copy(originalRows((await store.read()).schedules[plan.id]));
  const before = { sends: f.sends, signs: f.signingCalls, blockhashes: f.latestCalls };
  f.proofAvailable = true;
  await recoverSavedRewardPayouts({ store, chain: f.chain() });
  const restored = (await store.read()).schedules[plan.id];
  assert(Object.values(restored.payments).every(payment => payment.status !== 'paid'), 'the existing whole-inventory guard must still refuse this corrupt journal');
  assert.deepEqual(originalRows(restored), original);
  assert.deepEqual({ sends: f.sends, signs: f.signingCalls, blockhashes: f.latestCalls }, before);
});
