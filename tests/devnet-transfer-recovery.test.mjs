import test from 'node:test';
import assert from 'node:assert/strict';
import { Keypair, Transaction } from '@solana/web3.js';
import { createChain } from '../scripts/devnet-e2e/chain.mjs';
import { retryTransient } from '../scripts/devnet-e2e/retry.mjs';
import { createWalletManager } from '../scripts/devnet-e2e/wallets.mjs';
import { createBudget } from '../scripts/devnet-e2e/budget.mjs';

test('an uncertain transfer is not signed again by the transient retry wrapper', async () => {
  let sends = 0, blocks = 0;
  const connection = {
    getLatestBlockhash: async () => ({ blockhash: Keypair.generate().publicKey.toBase58(), lastValidBlockHeight: ++blocks + 100 }),
    sendRawTransaction: async () => { sends++; throw Error('fetch failed after broadcast'); },
    getSignatureStatus: async () => ({ value: null }),
  };
  const chain = createChain(connection), payer = Keypair.generate();
  let failure;
  try { await retryTransient(() => chain.transfer(payer, Keypair.generate().publicKey, 1000000n), { sleep: async () => {} }); }
  catch (error) { failure = error; }
  assert.equal(sends, 1, 'Ambiguous broadcasts must never produce replacement signatures.');
  assert.equal(blocks, 1);
  assert.equal(failure.retryable, false);
  assert.match(failure.signature, /^[1-9A-HJ-NP-Za-km-z]{64,88}$/);
});

test('a timed-out confirmation reconciles the original finalized signature', async () => {
  let signature, sends = 0;
  const bs58 = (await import('bs58')).default;
  const connection = {
    getLatestBlockhash: async () => ({ blockhash: Keypair.generate().publicKey.toBase58(), lastValidBlockHeight: 100 }),
    sendRawTransaction: async wire => { sends++; signature = bs58.encode(Transaction.from(wire).signature); return signature; },
    confirmTransaction: async () => { throw Error('confirmation timed out'); },
    getSignatureStatus: async wanted => { assert.equal(wanted, signature); return { value: { confirmationStatus: 'finalized', err: null } }; },
  };
  assert.equal(await createChain(connection).transfer(Keypair.generate(), Keypair.generate().publicKey, 1000000n), signature);
  assert.equal(sends, 1);
});

test('wallet funding never retries an ambiguous signer operation', async () => {
  let sends = 0;
  const wallets = createWalletManager({ chain: { transfer: async () => { sends++; throw Error('fetch failed'); } },
    funder: Keypair.generate(), budget: createBudget({ capLamports: 10000000n }) });
  wallets.create('recipient');
  await assert.rejects(wallets.fund('test', 'recipient', 1000000n), /fetch failed/);
  assert.equal(sends, 1);
});

test('refund cleanup never retries an ambiguous signer operation', async () => {
  let sends = 0;
  const wallets = createWalletManager({ chain: { rentFloor: async () => 890880, balance: async () => 2000000,
    transfer: async () => { sends++; throw Error('confirmation timed out'); } },
    funder: Keypair.generate(), budget: createBudget({ capLamports: 10000000n }) });
  wallets.create('recipient');
  assert.equal((await wallets.refundAll()).length, 1);
  assert.equal(sends, 1);
});

test('recipient deltas refuse imprecise RPC balances', async () => {
  const recipient = Keypair.generate().publicKey;
  const chain = createChain({ getTransaction: async () => ({ meta: { err: null, preBalances: [Number.MAX_SAFE_INTEGER + 1],
    postBalances: [Number.MAX_SAFE_INTEGER + 2] }, transaction: { message: { accountKeys: [recipient] } } }) });
  await assert.rejects(chain.accountDelta('receipt', recipient), /exact|integer|safe/i);
});
