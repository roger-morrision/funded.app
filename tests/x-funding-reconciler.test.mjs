import test from 'node:test';
import assert from 'node:assert/strict';
import { Keypair } from '@solana/web3.js';
import { rewardAddresses } from '../server/automatic-reward-chain.mjs';
import { reconcileXFundingRows } from '../server/x-funding-reconciler.mjs';
import { SOLANA_GENESIS } from '../solana-network.js';
import { xPrefundingBankFixture } from './helpers/x-wallet-prefund-bank-fixture.mjs';

const programId = Keypair.generate().publicKey.toBase58();
const authority = Keypair.generate();
const mint = Keypair.generate().publicKey.toBase58();
const vault = rewardAddresses({ programId, authority:authority.publicKey, mint }).vault.toBase58();
const batch = { withdrawalId:'ab'.repeat(32), totalAmount:'30', sources:[{ source:'a', amount:'10' }, { source:'b', amount:'20' }] };
const row = (source, amount, extra = {}) => ({ mint, batch, amount, status:'verification-pending', signature:'sig1', recipient:vault,
  startedAt:new Date(Date.now() - 600_000).toISOString(), ...extra });
function setup(rows) {
  const state = { launches:{ [mint]:{ onchainVerified:true, creatorWallet:'c', pumpFeeRoute:{ scope:'per-mint-v3', programId, initialAuthority:'i', protocolSplit:{} } } },
    v3CreatorRewardFunding:rows };
  return { state, store:{ read:async () => state, update:async fn => fn(state) } };
}
const proof = { signature:'sig1', amount:'30', recipient:vault, balanceDeltaVerified:true, cluster:'devnet', genesisHash:SOLANA_GENESIS.devnet };
const quiet = { log(){}, error(){} };

test('finalizes every member of a verified pending combined X funding', async () => {
  const { state, store } = setup({ a:row('a', '10'), b:row('b', '20') });
  // Older combined funding could use the claimant as fee payer.
  const legacyProof = { ...proof, feePayer:mint, feeLamports:10_000 };
  const done = await reconcileXFundingRows({ store, programId, authority, logger:quiet, loadFunding:async () => legacyProof });
  assert.deepEqual(done, ['sig1']);
  assert.deepEqual(['a', 'b'].map(k => state.v3CreatorRewardFunding[k].status), ['finalized', 'finalized']);
  assert.equal(state.v3CreatorRewardFunding.a.amount, '10');
  assert.equal(state.v3CreatorRewardFunding.b.amount, '20');
  assert.equal(state.v3CreatorRewardFunding.b.feePayer, mint);
});

test('legacy X funding reconciliation excludes native markers on every batch member', async () => {
  for (const marker of [
    { xWalletPreFunding:{ malformed:true } }, { xWalletPreFunding:null },
    { mode:'x-recipient-wallet-v1' }, { xWalletFeeProofs:null }, { xWalletFeeProofsHash:null },
  ]) {
    const { state, store } = setup({ a:row('a', '10'), b:row('b', '20', marker) });
    const before = structuredClone(state.v3CreatorRewardFunding);
    let loads = 0;
    const done = await reconcileXFundingRows({ store, programId, authority, logger:quiet, loadFunding:async () => {
      loads++;
      return proof;
    } });
    assert.deepEqual(done, []);
    assert.equal(loads, 0);
    assert.deepEqual(state.v3CreatorRewardFunding, before);
  }
});

test('legacy X funding cannot commit over a native sibling added during receipt loading', async () => {
  const { state, store } = setup({ a:row('a', '10'), b:row('b', '20') });
  let concurrent;
  const done = await reconcileXFundingRows({ store, programId, authority, logger:quiet, loadFunding:async () => {
    await store.update(current => {
      Object.assign(current.v3CreatorRewardFunding.b, {
        xWalletPreFunding:null, signedTransaction:'retained-wire', xWalletFeeProofsHash:'retained-hash',
      });
      concurrent = structuredClone(current.v3CreatorRewardFunding);
    });
    return proof;
  } });
  assert.deepEqual(done, []);
  assert.deepEqual(state.v3CreatorRewardFunding, concurrent);
});

test('the legacy worker leaves a native batch wire intact for the owner to finalize the same original', async t => {
  const bank = xPrefundingBankFixture(t, { count:2 });
  let result = await bank.run();
  for (const phase of ['automation', 'vault']) {
    assert.equal(result.data.phase, phase);
    result = await bank.run(bank.approve(result));
  }
  assert.equal(result.data.phase, 'funding');
  const send = bank.connection.sendRawTransaction;
  bank.connection.sendRawTransaction = async bytes => {
    bank.lost = true;
    return send(bytes);
  };
  assert.equal((await bank.run(bank.approve(result))).data.status, 'verification-pending');
  bank.lost = false;
  const pending = (await bank.store.read()).v3CreatorRewardFunding;
  const originals = Object.values(pending).map(row => row.xWalletPreFunding.attempts.funding);
  assert(originals.every(attempt => attempt.transactionBase64 && attempt.signature));
  const done = await reconcileXFundingRows({
    ...bank.options, logger:quiet, minAgeMs:0, now:Date.now() + 180_000,
  });
  assert.deepEqual(done, []);
  assert.deepEqual((await bank.store.read()).v3CreatorRewardFunding, pending);
  assert.equal((await bank.run()).status, 200);
  assert.equal(bank.signs, 3);
  assert.equal(bank.sends, 3);
  for (const [index, row] of Object.values((await bank.store.read()).v3CreatorRewardFunding).entries()) {
    assert.equal(row.status, 'finalized');
    assert.equal(row.signedTransaction, originals[index].transactionBase64);
    assert.equal(row.signature, originals[index].signature);
    assert.equal(row.xWalletFeeProofs.length, 3);
  }
});

test('leaves rows alone when the transfer does not verify, is too new, or members disagree', async () => {
  for (const [rows, load] of [
    [{ a:row('a', '10'), b:row('b', '20') }, async () => null],
    [{ a:row('a', '10', { startedAt:new Date().toISOString() }), b:row('b', '20') }, async () => proof],
    [{ a:row('a', '10'), b:row('b', '20', { signature:'other' }) }, async () => proof],
    [{ a:row('a', '10'), b:row('b', '20') }, async () => ({ ...proof, amount:'29' })],
  ]) {
    const { state, store } = setup(rows);
    assert.deepEqual(await reconcileXFundingRows({ store, programId, authority, logger:quiet, loadFunding:load }), []);
    assert.equal(state.v3CreatorRewardFunding.a.status, 'verification-pending');
  }
});
