import test from 'node:test';
import assert from 'node:assert/strict';
import { Keypair } from '@solana/web3.js';
import { rewardAddresses } from '../server/automatic-reward-chain.mjs';
import { reconcileXFundingRows } from '../server/x-funding-reconciler.mjs';
import { SOLANA_GENESIS } from '../solana-network.js';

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
  const done = await reconcileXFundingRows({ store, programId, authority, logger:quiet, loadFunding:async () => proof });
  assert.deepEqual(done, ['sig1']);
  assert.deepEqual(['a', 'b'].map(k => state.v3CreatorRewardFunding[k].status), ['finalized', 'finalized']);
  assert.equal(state.v3CreatorRewardFunding.a.amount, '10');
  assert.equal(state.v3CreatorRewardFunding.b.amount, '20');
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
