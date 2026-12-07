import test from 'node:test';
import assert from 'node:assert/strict';
import { Keypair, SystemProgram } from '@solana/web3.js';
import bs58 from 'bs58';
import creatorPayout from '../scripts/devnet-e2e/flows/creator-payout.mjs';
import { prepareWalletPaidClaim, verifyWalletPaidClaim } from '../server/wallet-paid-claim.mjs';

test('creator verification rejects an unproven replay and overpayment', async () => {
  const result = { mint: 'mint', proofs: [{ status: 'finalized', signature: 'payment' }], anonymous: 401,
    replay: { status: 409, signature: null } };
  await assert.rejects(creatorPayout.verify({}, result), /repeated request/i);
  await assert.rejects(creatorPayout.verify({}, { ...result, replay: { status: 200, signature: 'different' } }), /different payment/);
  const ctx = { env: {}, api: { get: async () => ({ ok: true, data: { overview: { receivers: [
    { id: 'creator', allocatedLamports: '100', confirmedPaidLamports: '101' },
  ] } } }) } };
  await assert.rejects(creatorPayout.verify(ctx, { ...result, replay: { status: 200, signature: 'payment' } }), /more than allocated/);
});

test('creator payout signs the wallet-paid transaction and replays the same payment', async () => {
  const creator = Keypair.generate(), authority = Keypair.generate().publicKey;
  const mint = Keypair.generate().publicKey.toBase58(), wallet = creator.publicKey.toBase58();
  const instruction = SystemProgram.transfer({ fromPubkey: authority, toPubkey: creator.publicKey, lamports: 100 });
  const transaction = prepareWalletPaidClaim({ instructions: [instruction], wallet,
    blockhash: bs58.encode(new Uint8Array(32).fill(7)) });
  const proof = { mint, recipient: wallet, collectionSignature: 'collection', signature: 'payment', status: 'finalized' };
  let signed = 0;
  const ctx = { state: { launch: { mint, creator: wallet } }, wallets: new Map([['creator-launch-standard', creator]]),
    env: {}, api: {
      get: async () => ({ ok: true, data: { overview: { receivers: [{ id: 'creator', allocatedLamports: '100' }] }, collections: [{ signature: 'collection' }] } }),
      post: async (path, body, options) => {
        if (path.endsWith('/session/prepare')) return { status: 200, data: { challengeId: 'challenge', statement: wallet } };
        if (path.endsWith('/session/verify')) return { status: 200, setCookie: ['funded_referral_session=test'], data: { authenticated: true, wallet } };
        if (!options?.cookie) return { status: 401 };
        if (body.walletSignedTransaction) {
          verifyWalletPaidClaim({ signedTransaction: body.walletSignedTransaction, instructions: [instruction], wallet, authority });
          signed++;
          return { status: 200, data: proof };
        }
        return signed ? { status: 200, data: proof } : { status: 202, data: {
          status: 'awaiting-wallet-signature', mint, recipient: wallet, collectionSignature: 'collection', transaction } };
      },
    } };
  const result = await creatorPayout.run(ctx);
  assert.equal(signed, 1);
  assert.equal(result.proofs[0].signature, 'payment');
  assert.deepEqual(result.replay, { status: 200, signature: 'payment' });
});
