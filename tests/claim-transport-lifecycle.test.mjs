import test from 'node:test';
import assert from 'node:assert/strict';
import bs58 from 'bs58';
import { Keypair, SystemProgram, Transaction } from '@solana/web3.js';
import { processLifecycle } from '../server/process-lifecycle.mjs';
import { submitCreatorSettlement } from '../server/creator-settlement-transaction.mjs';
import { boundedClaimWork, ensureJournaledClaimAutomation } from '../server/v3-claim-automation.mjs';
import { withFundingProofDeadline } from '../server/v3-funding-proof-deadline.mjs';
import { xWalletRouteFixture } from './helpers/x-wallet-route-fixture.mjs';
import { createAutomaticRewardChain } from '../server/automatic-reward-chain.mjs';

for (const outcome of ['success', 'failure']) {
  test(`a journaled creator transport stays owned after response timeout until late send ${outcome}`, async () => {
    const authority = Keypair.generate();
    const recipient = Keypair.generate().publicKey;
    const transaction = new Transaction({ feePayer:authority.publicKey, recentBlockhash:String(recipient) })
      .add(SystemProgram.transfer({ fromPubkey:authority.publicKey, toPubkey:recipient, lamports:1 }));
    transaction.sign(authority);
    const archive = { wire:transaction.serialize(), signature:bs58.encode(transaction.signature) };
    const { promise: ack, resolve, reject } = Promise.withResolvers();
    const sends = [];
    const connection = {
      isBlockhashValid: async () => ({ value:true }),
      sendRawTransaction: async bytes => {
        sends.push(Buffer.from(bytes));
        return ack;
      },
    };
    const request = processLifecycle.runRoot({ group:'claim', name:'fixture-submit' }, () =>
      submitCreatorSettlement({ connection, transaction, authority, waitForFinalization:false, timeoutMs:5 }));
    try {
      await assert.rejects(request, { code:'V3_CLAIM_PENDING' });
      let drained = false;
      const drain = processLifecycle.drain(['claim']).then(() => { drained = true; });
      await new Promise(setImmediate);
      assert.equal(drained, false);
      assert.deepEqual(sends, [archive.wire]);
      if (outcome === 'success') resolve(archive.signature);
      else reject(new Error('Synthetic late RPC failure'));
      await drain;
      assert.deepEqual(sends, [archive.wire]);
    } finally {
      resolve(archive.signature);
    }
  });
}

test('claim preparation retains a late signing continuation beneath its deadline', async () => {
  const { promise: signer, resolve } = Promise.withResolvers();
  let signed = false;
  const claim = processLifecycle.runRoot({ group:'claim', name:'fixture-signing' }, () =>
    boundedClaimWork(async () => { await signer; signed = true; }, 5));
  try {
    await assert.rejects(claim, { code:'V3_CLAIM_DEADLINE' });
    let drained = false;
    const drain = processLifecycle.drain(['claim']).then(() => { drained = true; });
    await new Promise(setImmediate);
    assert.equal(drained, false);
    resolve();
    await drain;
    assert.equal(signed, true);
  } finally {
    resolve();
  }
});

test('journaled automation initialization retains its one original while the send acknowledgment is outstanding', async () => {
  const authority = Keypair.generate();
  const key = () => Keypair.generate().publicKey;
  const input = { mint:key(), programId:key(), creator:key(), policy:key(), recipients:Array.from({ length:4 }, key) };
  const blockhash = String(key());
  const state = {};
  const store = { read:async () => state, update:async update => update(state) };
  const { promise: ack, resolve } = Promise.withResolvers();
  let sends = 0;
  let journal;
  const connection = {
    getAccountInfo: async () => null,
    getLatestBlockhash: async () => ({ blockhash, lastValidBlockHeight:10 }),
    isBlockhashValid: async () => ({ value:true }),
    sendRawTransaction: async bytes => {
      sends++;
      journal = state.v3MintAutomationInitializations[String(input.mint)];
      assert.equal(journal.signedTransaction, Buffer.from(bytes).toString('base64'));
      return ack;
    },
  };
  const initialize = () => ensureJournaledClaimAutomation({
    input, connection, authority, store, read:async work => work({ connection }),
    run:work => boundedClaimWork(work, 100), authorize:() => true,
    retryState:async () => ({ retry:false }), submissionTimeoutMs:5, qaSourceActors:null,
  });
  try {
    const result = await processLifecycle.runRoot({ group:'claim', name:'fixture-automation' }, initialize);
    assert.equal(sends, 1);
    assert.deepEqual(result, { ready:false, initializationSignature:journal.signature });
    let drained = false;
    const drain = processLifecycle.drain(['claim']).then(() => { drained = true; });
    await new Promise(setImmediate);
    assert.equal(drained, false);
    assert.deepEqual(await initialize(), result);
    resolve(journal.signature);
    await drain;
    assert.equal(sends, 1);
    assert.equal(state.v3MintAutomationInitializations[String(input.mint)], journal);
  } finally {
    resolve(journal?.signature);
  }
});

test('a timed-out read-only funding proof retains an admitted store read without entering persistence', async () => {
  const { promise: rawRead, resolve } = Promise.withResolvers();
  let reads = 0;
  const proof = processLifecycle.runRoot({ group:'claim', name:'fixture-proof' }, () =>
    withFundingProofDeadline({
      connectionFactory:() => ({}),
      store:{ read:() => { reads++; return rawRead; }, update:() => assert.fail('Proof cannot persist after timeout') },
      timeoutMs:5,
    }, ({ store }) => store.update(() => assert.fail('Expired proof cannot change even the draft'))));
  try {
    await assert.rejects(proof, { code:'V3_PROOF_TIMEOUT' });
    assert.equal(reads, 1);
    let drained = false;
    const drain = processLifecycle.drain(['claim']).then(() => { drained = true; });
    await new Promise(setImmediate);
    assert.equal(drained, false);
    resolve({});
    await drain;
  } finally {
    resolve({});
  }
});

test('wallet-paid X authorization retains the sibling wallet read when the X session lookup fails', async t => {
  const { promise: pendingWallet, resolve } = Promise.withResolvers();
  let duringPayment = false, wallet;
  const { post, f } = await xWalletRouteFixture(t, { routeOverrides:{
    xSession:async () => {
      if (duringPayment) throw Error('Fixture failed to read X session');
      return { user:{ id:'123' } };
    },
    referralSession:async () => duringPayment ? pendingWallet : { wallet, expiresAt:Date.now()+60_000 },
    rewardChainFactory:options => ({
      ...createAutomaticRewardChain(options),
      executeWalletX:async () => {
        duringPayment = true;
        await options.xWalletClaim.assertCurrent();
        assert.fail('No payment after session lookup failure');
      },
    }),
  } });
  wallet = String(f.wallet.publicKey);
  try {
    const response = await processLifecycle.runRoot({ group:'claim', name:'fixture-x-wallet-session' }, () => post({}));
    assert.equal(response.status, 503);
    assert.equal(response.data.code, 'X_WALLET_CLAIM_PENDING');
    assert.equal(duringPayment, true);
    let drained = false;
    const drain = processLifecycle.drain(['claim']).then(() => { drained = true; });
    await new Promise(setImmediate);
    assert.equal(drained, false);
    resolve({ wallet, expiresAt:Date.now()+60_000 });
    await drain;
    assert.equal(f.signs+f.sends, 0);
  } finally {
    resolve(null);
    await processLifecycle.drain(['claim']);
  }
});
