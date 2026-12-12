import test from 'node:test';
import assert from 'node:assert/strict';
import { Keypair, SystemProgram, Transaction } from '@solana/web3.js';
import { createWalletSessionController } from '../src/app/controllers/wallet-session.js';
import { claimXReward, claimXRewardsBatch } from '../src/features/rewards/claim-x-reward.js';
import { createClaimTogether, walletClaimSigner, walletPayingRequest } from '../src/features/shared/wallet-claim.js';

const primary = Keypair.generate();
const alternate = Keypair.generate();
const authority = Keypair.generate();
const mint = Keypair.generate().publicKey.toBase58();
const source = 'original-collection';
const blockhash = Keypair.generate().publicKey.toBase58();
const approvalId = 'a'.repeat(64);
const amountLamports = '31000';
const batchPath = `/api/tokens/${mint}/v3-x-claim-batch/execute`;

function walletFixture() {
  const prompts = [];
  const providerFor = key => ({
    publicKey: key.publicKey,
    async signTransaction(transaction) {
      prompts.push([key.publicKey.toBase58(), 1]);
      transaction.partialSign(key);
      return transaction;
    },
  });
  const primaryProvider = providerFor(primary);
  const alternateProvider = providerFor(alternate);
  const appState = {
    wallet: primaryProvider,
    connectedWalletAddress: primary.publicKey.toBase58(),
    walletVersion: 1,
    walletAddress: provider => provider.publicKey.toBase58(),
    getSolana: async () => ({ Transaction }),
    getTradePreviewConnection: async () => ({ getLatestBlockhash: async () => ({ blockhash }) }),
  };
  Object.assign(appState, createWalletSessionController(appState));
  const switchWallet = () => {
    const provider = appState.wallet === primaryProvider ? alternateProvider : primaryProvider;
    appState.wallet = provider;
    appState.connectedWalletAddress = provider.publicKey.toBase58();
    appState.walletVersion++;
  };
  return { appState, prompts, switchWallet };
}

function preparedApproval(wallet, { multiple = false } = {}) {
  const transaction = new Transaction({ feePayer: wallet, recentBlockhash: blockhash }).add(
    SystemProgram.transfer({ fromPubkey: authority.publicKey, toPubkey: wallet, lamports: Number(amountLamports) }),
  ).serialize({ requireAllSignatures: false, verifySignatures: false }).toString('base64');
  const address = wallet.toBase58();
  return {
    status: 'awaiting-wallet-signature', mode: 'x-recipient-wallet-v1', phase: 'payout',
    walletApprovalId: approvalId, mint, wallet: address, recipient: address, feePayer: address,
    accountRentPayer: authority.publicKey.toBase58(), quotedNetworkFeeLamports: '10000',
    maximumNetworkFeeLamports: '5010000', maximumPriorityFeeLamports: '5000000',
    maximumWalletDebitLamports: '5010000', authorityAccountRentLamports: '1000',
    ...(multiple ? { transactions: [transaction, transaction] } : { transaction }),
  };
}

function batchClaim(fixture, transport, callbacks = {}) {
  const { appState } = fixture;
  const session = appState.captureWalletSession();
  return claimXRewardsBatch({
    session, mint, assertCurrent: appState.assertWalletSessionCurrent, ensureSession: async () => true,
    request: walletPayingRequest(appState, session, transport, callbacks),
  });
}

const approvalStopped = error =>
  error.code === 'X_WALLET_APPROVAL_STOPPED' && /Wallet account changed/.test(error.cause?.message);

for (const stage of [
  'Solana SDK load', 'blockhash lookup', 'failed blockhash lookup',
  'approval callback', 'async approval callback', 'group approval callback',
]) {
  test(`switching wallets during ${stage} stops the original before a wallet prompt or signed relay`, async () => {
    const fixture = walletFixture();
    const { appState, switchWallet, prompts } = fixture;
    const group = stage === 'group approval callback';
    const paths = [];
    let callbackCalls = 0;
    if (stage === 'Solana SDK load') {
      appState.getSolana = async () => {
        await Promise.resolve();
        switchWallet();
        return { Transaction };
      };
    }
    if (stage.endsWith('blockhash lookup')) {
      appState.getTradePreviewConnection = async () => ({
        async getLatestBlockhash() {
          await Promise.resolve();
          switchWallet();
          if (stage === 'failed blockhash lookup') throw new Error('Blockhash RPC unavailable');
          return { blockhash };
        },
      });
    }
    if (group) {
      appState.wallet.signAllTransactions = async transactions => {
        prompts.push([primary.publicKey.toBase58(), transactions.length]);
        return transactions;
      };
    }

    await assert.rejects(batchClaim(fixture, async (path, { body }) => {
      paths.push(path);
      assert.equal(body.walletSignedTransaction, undefined);
      assert.equal(body.walletSignedTransactions, undefined);
      return { data: preparedApproval(primary.publicKey, { multiple: group }) };
    }, {
      onApprovalRequested() {
        callbackCalls++;
        if (stage === 'async approval callback') return Promise.resolve().then(switchWallet);
        if (stage.endsWith('approval callback')) switchWallet();
      },
    }), approvalStopped);
    assert.deepEqual(prompts, []);
    assert.equal(callbackCalls, stage.endsWith('approval callback') ? 1 : 0);
    assert.deepEqual(paths, [batchPath]);
  });
}

test('switching wallets after the first individual signature stops the second prompt and signed relay', async () => {
  const fixture = walletFixture();
  const { appState, switchWallet, prompts } = fixture;
  const sign = appState.wallet.signTransaction;
  appState.wallet.signTransaction = async transaction => {
    const signed = await sign(transaction);
    switchWallet();
    return signed;
  };
  const requests = [];

  await assert.rejects(batchClaim(fixture, async (path, { body }) => {
    requests.push({ path, body });
    return { data: preparedApproval(primary.publicKey, { multiple: true }) };
  }), approvalStopped);
  assert.deepEqual(prompts, [[primary.publicKey.toBase58(), 1]]);
  assert.deepEqual(requests, [{ path: batchPath, body: { expectedReceivingWallet: primary.publicKey.toBase58() } }]);
});

test('switching wallets after receiving a signature stops the signed relay', async () => {
  const fixture = walletFixture();
  const requests = [];
  await assert.rejects(batchClaim(fixture, async (path, { body }) => {
    requests.push({ path, body });
    return { data: body.walletSignedTransaction ? { status: 'paid' } : preparedApproval(primary.publicKey) };
  }, { onApprovalSigned: fixture.switchWallet }), /Wallet account changed|same claim/);
  assert.deepEqual(fixture.prompts, [[primary.publicKey.toBase58(), 1]]);
  assert.deepEqual(requests, [{ path: batchPath, body: { expectedReceivingWallet: primary.publicKey.toBase58() } }]);
});

test('switching wallets during preparation stops the wrapper from polling the original again', async () => {
  const fixture = walletFixture();
  const requests = [];
  await assert.rejects(batchClaim(fixture, async (path, { body }) => {
    requests.push({ path, body });
    if (requests.length === 1) {
      fixture.switchWallet();
      return { data: { status: 'verifying', retryable: true } };
    }
    return { data: preparedApproval(primary.publicKey) };
  }), /Wallet account changed|Wallet approval stopped/);
  assert.deepEqual(fixture.prompts, []);
  assert.deepEqual(requests, [{ path: batchPath, body: { expectedReceivingWallet: primary.publicKey.toBase58() } }]);
});

for (const batch of [false, true]) {
  test(`a ${batch ? 'batch' : 'single'} claim uses the alternate connected wallet for preparation, polls and signed relay`, async () => {
    const { appState, switchWallet, prompts } = walletFixture();
    switchWallet();
    const session = appState.captureWalletSession();
    const address = alternate.publicKey.toBase58();
    const path = batch ? batchPath : `/api/tokens/${mint}/v3-x-claim/${source}/execute`;
    const proof = {
      status: 'paid', mint, wallet: address, amountLamports,
      ...(batch ? { collections: [source] } : { collectionSignature: source }),
      payment: { signature: 'finalized-payment', finalized: true, balanceDeltaVerified: true, amount: amountLamports },
    };
    const requests = [];
    const transport = async (requestPath, { body, assertWalletCurrent }) => {
      assert.equal(assertWalletCurrent, undefined);
      requests.push({ path: requestPath, body });
      if (body.walletSignedTransaction) {
        const transaction = Transaction.from(Buffer.from(body.walletSignedTransaction, 'base64'));
        assert.equal(transaction.feePayer.toBase58(), address);
        assert.equal(transaction.verifySignatures(false), true);
        return { data: { status: 'verifying', retryable: true } };
      }
      if (requests.length === 1 && batch) return { data: { status: 'verifying' } };
      return { data: requests.length === (batch ? 2 : 1) ? preparedApproval(alternate.publicKey) : proof };
    };
    let request = walletPayingRequest(appState, session, transport);
    if (batch) {
      const together = createClaimTogether(walletClaimSigner(appState, session));
      together.join(1);
      request = together.task().wrap(transport);
    }
    const claim = batch ? claimXRewardsBatch : claimXReward;
    const result = await claim({
      session, mint, collectionSignature: source, amountLamports, request,
      ensureSession: async walletSession => walletSession.address === address,
      assertCurrent: appState.assertWalletSessionCurrent, sleep: async () => {},
    });

    assert.deepEqual(result, proof);
    assert.deepEqual(prompts, [[address, 1]]);
    assert.deepEqual(requests.map(item => item.path), [path, path, ...(batch ? [path] : []),
      batch ? path.replace(/\/execute$/, '/status') : path]);
    assert.deepEqual(requests.map(({ body }) => {
      const { walletSignedTransaction, ...fields } = body;
      return fields;
    }), [
      { expectedReceivingWallet: address },
      ...(batch ? [{ expectedReceivingWallet: address }] : []),
      { expectedReceivingWallet: address, walletApprovalId: approvalId },
      { expectedReceivingWallet: address, ...(batch ? { walletApprovalId: approvalId } : {}) },
    ]);
  });
}
