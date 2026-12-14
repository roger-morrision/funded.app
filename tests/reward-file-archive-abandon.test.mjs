import test from 'node:test';
import assert from 'node:assert/strict';
import { mkdtemp, rm } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import * as file from '../server/automatic-reward-file-repository.mjs';

async function fixture(t, repository) {
  const dir = await mkdtemp(join(tmpdir(), 'reward-file-archive-abandon-'));
  t.after(() => rm(dir, { recursive:true, force:true }));
  const store = repository.createAutomaticRewardFileRepository(join(dir, 'ledger.json'));
  await store.transaction(state => { state.schedules.original = { id:'original', state:'signing' }; });
  let capability;
  capability = repository.installAutomaticRewardStoreBoundary(store, mutator =>
    repository.commitAutomaticRewardStoreTransaction(store, capability, mutator).then(result => result.result));
  return { store, capability };
}

test('an exact provably unsigned FILE slot can settle during drain without deleting the retained row or allowing replay', async t => {
  assert.equal(typeof file.abandonUnsignedAutomaticRewardStoreArchive, 'function');
  const { store, capability } = await fixture(t, file);
  const another = await fixture(t, file);
  const slot = file.reserveAutomaticRewardStoreArchive(store, capability);
  const { promise: refused, reject } = Promise.withResolvers();
  const preSign = refused.catch(() => file.abandonUnsignedAutomaticRewardStoreArchive(store, capability, slot));
  let drained = false;
  const draining = file.drainAutomaticRewardTransactions().then(() => { drained = true; });
  await new Promise(setImmediate);
  assert.equal(drained, false);
  assert.throws(() => file.abandonUnsignedAutomaticRewardStoreArchive(store, capability, { ...slot }), /exact|unused/i);
  assert.throws(() => file.abandonUnsignedAutomaticRewardStoreArchive(another.store, another.capability, slot), /exact|unused/i);
  reject(new Error('Fixture pre-sign authorization refusal'));
  await preSign;
  await draining;
  assert.deepEqual((await store.read()).schedules.original, { id:'original', state:'signing' });
  assert.throws(() => file.abandonUnsignedAutomaticRewardStoreArchive(store, capability, slot), /exact|unused/i);
  assert.throws(() => file.commitAutomaticRewardStoreTransaction(store, capability, () => assert.fail('No archive replay'), {
    archiveSlot:slot,
  }), /exact|unused/i);
});

test('an authority signing rejection leaves the started FILE archive slot held during drain', async t => {
  // An independent repository module instance isolates the deliberately unconfirmed drain.
  const repository = await import('../server/automatic-reward-file-repository.mjs?signing-rejection');
  assert.equal(typeof repository.markAutomaticRewardStoreArchiveSigning, 'function');
  const { store, capability } = await fixture(t, repository);
  const slot = repository.reserveAutomaticRewardStoreArchive(store, capability);
  const { promise: signer, reject } = Promise.withResolvers();
  repository.markAutomaticRewardStoreArchiveSigning(store, capability, slot);
  let drained = false;
  void repository.drainAutomaticRewardTransactions().then(() => { drained = true; });
  reject(new Error('Fixture signer response is inconclusive'));
  await assert.rejects(signer, /inconclusive/);
  assert.throws(() => repository.abandonUnsignedAutomaticRewardStoreArchive(store, capability, slot), /signing/i);
  await new Promise(setImmediate);
  assert.equal(drained, false);
  assert.deepEqual((await store.read()).schedules.original, { id:'original', state:'signing' });
});
