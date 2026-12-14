import test from 'node:test';
import assert from 'node:assert/strict';
import { Keypair, Transaction } from '@solana/web3.js';
import { loadFinalizedV3RewardFunding } from '../server/v3-reward-funding-proof.mjs';
import { buildV3PolicyApproval, buildV3PolicyDisbursement } from '../server/v3-policy-builders.mjs';
import { createWorkerLifecycle } from '../server/worker-lifecycle.mjs';

// A finalized referral payout (category 2) as getTransaction returns it, paid for by `feePayer`.
const key = () => Keypair.generate().publicKey.toBase58();
const programId = key(), mint = key(), creator = key(), authority = Keypair.generate(), wallet = Keypair.generate();
const split = { operationsPercent: 40, referralLevelPercents: [3, 1.25, 0.75], communityPercent: 20, buybackPercent: 25 };
const input = { programId, mint, authority: authority.publicKey.toBase58(), creator, withdrawalId: Buffer.alloc(32, 7), category: 2,
  beneficiary: 4, amount: 50_000n, recipient: wallet.publicKey.toBase58(), split, auto: true };
const payout = buildV3PolicyDisbursement({ ...input, holderAmount: 0n }), approval = buildV3PolicyApproval(input);
const FEE = 10_000;

function finalized({ feePayer = wallet.publicKey, recipientCredit = 50_000 - FEE }) {
  const message = new Transaction({ feePayer, recentBlockhash: key() }).add(approval.instruction, payout.instruction).compileMessage();
  const keys = message.accountKeys.map(entry => entry.toBase58());
  const preBalances = keys.map(() => 1_000_000), postBalances = [...preBalances];
  postBalances[keys.indexOf(payout.vault.toBase58())] -= 50_000;
  postBalances[keys.indexOf(wallet.publicKey.toBase58())] += recipientCredit;
  return { slot: 10, blockTime: 1, meta: { err: null, fee: FEE, preBalances, postBalances },
    transaction: { signatures: ['sig'], message } };
}
const load = (transaction, extra = {}) => loadFinalizedV3RewardFunding({ ...input, signature: 'sig', transaction, initialAuthority: input.authority,
  protectedPolicy: true, cluster: 'devnet',
  verifyWithdrawal: async () => ({ verified: true, address: payout.withdrawal }),
  verifyPolicy: async () => ({ verified: true, protectedPolicy: true, address: payout.policy.address, withdrawnLamports: [0n, 0n, 50_000n, 0n, 0n, 0n] }),
  verifyApproval: async () => ({ verified: true, address: approval.approval }), ...extra });

test('a payout the claiming wallet paid the fee for is proven with the payout less that fee', async () => {
  const proof = await load(finalized({}));
  assert.ok(proof);
  assert.equal(proof.feePayer, wallet.publicKey.toBase58());
  assert.equal(proof.feeLamports, FEE);
  assert.equal(proof.amount, '50000');
  assert.equal(proof.balanceDeltaVerified, true);
  assert.equal(proof.authorization, 'immutable-mint-automation');
});

test('a wallet-paid payout whose credit does not match the amount less the fee is not proven', async () => {
  assert.equal(await load(finalized({ recipientCredit: 50_000 })), null);
  assert.equal(await load(finalized({ recipientCredit: 50_000 - FEE - 1 })), null);
  assert.equal(await load(finalized({}), { protectedPolicy: false }), null, 'wallet-paid payouts need the protected policy');
});

test('an app-paid payout still needs the full amount credited', async () => {
  assert.ok(await load(finalized({ feePayer: authority.publicKey, recipientCredit: 50_000 })));
  assert.equal(await load(finalized({ feePayer: authority.publicKey, recipientCredit: 50_000 - FEE })), null);
});

test('funding proof drain joins pending policy verification after withdrawal verification fails', async () => {
  const policy = Promise.withResolvers();
  const worker = createWorkerLifecycle({ name:'funding-proof-test' });
  const proof = await worker.run(() => load(finalized({}), {
    verifyPolicy: () => policy.promise,
    verifyWithdrawal: async () => { throw new Error('Withdrawal read unavailable'); },
  }));
  assert.equal(proof, null);
  worker.stop();
  let drained = false;
  const drain = worker.drain().then(() => { drained = true; });
  await new Promise(resolve => setImmediate(resolve));
  try { assert.equal(drained, false); }
  finally { policy.resolve(null); }
  await drain;
});
