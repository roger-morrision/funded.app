import bs58 from 'bs58';
import { ComputeBudgetProgram, PublicKey, SystemProgram, Transaction, TransactionInstruction } from '@solana/web3.js';
import { defineFlow, FlowBlockedError } from '../flow.mjs';
import { FLOW_BUDGETS_LAMPORTS } from '../budget.mjs';
import { apiCheck, hasEnv, targetMint } from './common.mjs';
import { expectStatus, postRetry, retryTransient } from './feature-support.mjs';

const MEMO_PROGRAM = new PublicKey('MemoSq4gqABAXKb96qnH8TysNcWxMyWCqXgDLGmfcHr');
const PACKAGE_ID = '10x'; // cheapest package
const FEE_HEADROOM = 5_000_000n;

// The exact signed payment the server journals and verifies: [optional compute budget] transfer + memo.
export function buildBoostPayment({ quote, payer, blockhash }) {
  const tx = new Transaction({ recentBlockhash: blockhash, feePayer: payer.publicKey }).add(
    ComputeBudgetProgram.setComputeUnitLimit({ units: 30_000 }),
    SystemProgram.transfer({ fromPubkey: payer.publicKey, toPubkey: new PublicKey(quote.recipient), lamports: BigInt(quote.lamports) }),
    new TransactionInstruction({ programId: MEMO_PROGRAM, keys: [], data: Buffer.from(quote.memo, 'utf8') }));
  tx.sign(payer);
  return { tx, signature: bs58.encode(tx.signature) };
}

export default defineFlow({
  id: 'boost-purchase', status: 'complete', needs: ['FUNDED_E2E_FUNDER_KEY_FILE', 'launched mint', `about 0.8 SOL (the ${PACKAGE_ID} boost is priced in USD and paid to the server boost wallet)`],
  budgetLamports: FLOW_BUDGETS_LAMPORTS['boost-purchase'],
  steps: ['GET /api/boosts: enabled, packages, no active boost for the target mint',
    `POST /api/boosts/quote for the ${PACKAGE_ID} package with a fresh throwaway payer; fund exactly the quoted lamports`,
    'POST /api/boosts/prepare (server records the blockhash window), sign transfer + memo with that blockhash',
    'POST /api/boosts/confirm with the signed transaction BEFORE broadcast: 202 pending (payment journaled)',
    'Broadcast, wait for finalization, POST /api/boosts/confirm: 201 receipt; repeat is idempotent (200)',
    'GET /api/boosts?mint= shows the boost active and in history; a bogus signature for the paid quote mints no second receipt'],
  pre: async ctx => [await apiCheck(ctx, 'boosts-enabled', '/api/boosts', d => d.enabled === true), hasEnv(ctx, 'FUNDED_E2E_FUNDER_KEY_FILE')],
  async run(ctx) {
    const mint = targetMint(ctx);
    const before = expectStatus(await ctx.api.get(`/api/boosts?mint=${mint}`), 200, 'boosts before');
    if (before.enabled !== true) throw new FlowBlockedError('Boost purchases are disabled on this server.');
    const payer = ctx.wallets.create('payer-boost');
    const quoted = await postRetry(ctx, '/api/boosts/quote', { mint, payer: payer.publicKey.toBase58(), packageId: PACKAGE_ID, paymentProtocol: 'journal-v1' });
    const quote = expectStatus(quoted, 201, 'boost quote');
    if (quote.mint !== mint || quote.packageId !== PACKAGE_ID || !quote.memo?.endsWith(quote.id)) throw new Error('Boost quote does not match the request.');
    await ctx.wallets.fund('boost-purchase', 'payer-boost', BigInt(quote.lamports) + FEE_HEADROOM);
    const prepared = expectStatus(await postRetry(ctx, '/api/boosts/prepare', { quoteId: quote.id }), 200, 'boost prepare');
    const { tx, signature } = buildBoostPayment({ quote, payer, blockhash: prepared.blockhash });
    const signedTransaction = tx.serialize().toString('base64');
    const pending = expectStatus(await postRetry(ctx, '/api/boosts/confirm', { quoteId: quote.id, signature, signedTransaction }), 202, 'boost confirm before broadcast');
    const { connection } = ctx.chain;
    await retryTransient(() => connection.sendRawTransaction(tx.serialize(), { preflightCommitment: 'confirmed' }));
    await retryTransient(async () => {
      const done = await connection.confirmTransaction({ signature, blockhash: prepared.blockhash, lastValidBlockHeight: prepared.expiryUpperBound }, 'finalized');
      if (done.value.err) throw new Error(`Boost payment failed on chain: ${signature}`);
    });
    const receiptResponse = await postRetry(ctx, '/api/boosts/confirm', { quoteId: quote.id, signature });
    const receipt = expectStatus(receiptResponse, 201, 'boost confirm');
    const again = expectStatus(await postRetry(ctx, '/api/boosts/confirm', { quoteId: quote.id, signature }), 200, 'boost confirm repeat');
    const listed = expectStatus(await ctx.api.get(`/api/boosts?mint=${mint}`), 200, 'boosts after');
    // Not retried: an unknown signature is answered 202 pending or 503 (proof unavailable), never a receipt.
    const reused = await ctx.api.post('/api/boosts/confirm', { quoteId: quote.id, signature: '1'.repeat(87) });
    return { mint, quote, pending, signature, receipt, again, listed, reusedStatus: reused.status };
  },
  async verify(ctx, r) {
    if (r.pending.status !== 'pending' || r.pending.journaled !== true) throw new Error('The pre-broadcast confirm did not journal the payment.');
    const { receipt } = r;
    if (receipt.status !== 'finalized' || receipt.signature !== r.signature || receipt.mint !== r.mint || BigInt(receipt.lamports) !== BigInt(r.quote.lamports)) throw new Error('Boost receipt does not match the payment.');
    if (r.again.signature !== r.signature) throw new Error('Repeating confirm was not idempotent.');
    const active = r.listed.active?.[r.mint];
    if (!active) throw new Error('GET /api/boosts?mint= does not show the boost active.');
    if (!(r.listed.history || []).some(row => row.signature === r.signature)) throw new Error('Boost history does not include the receipt.');
    if (r.reusedStatus === 201) throw new Error('A bogus signature minted a second receipt for a paid quote.');
    return { mint: r.mint, quoteId: r.quote.id, signature: r.signature, lamports: String(r.quote.lamports), recipient: r.quote.recipient,
      active: { multiplier: active.multiplier ?? receipt.multiplier, expiresAt: active.expiresAt ?? receipt.expiresAt } };
  },
});
