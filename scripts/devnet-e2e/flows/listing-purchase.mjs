import { readFile } from 'node:fs/promises';
import { Keypair, PublicKey, SystemProgram, TransactionInstruction } from '@solana/web3.js';
import {
  MINT_SIZE, TOKEN_PROGRAM_ID, createAssociatedTokenAccountIdempotentInstruction, createBurnCheckedInstruction,
  createInitializeMintInstruction, createTransferCheckedInstruction, getAssociatedTokenAddressSync, getMinimumBalanceForRentExemptMint,
} from '@solana/spl-token';
import bs58 from 'bs58';
import { defineFlow, FlowBlockedError } from '../flow.mjs';
import { FLOW_BUDGETS_LAMPORTS } from '../budget.mjs';
import { apiCheck, hasEnv } from './common.mjs';
import { expectStatus, postRetry, retryTransient } from './feature-support.mjs';
import { listingMemo } from '../../../listing-policy.js';

const MEMO_PROGRAM = new PublicKey('MemoSq4gqABAXKb96qnH8TysNcWxMyWCqXgDLGmfcHr');
const TOKEN_SOURCE_ENV = 'FUNDED_E2E_TOKEN_SOURCE_KEY_FILE';

// Moves the minimum $RICH from a Devnet-only holder to the throwaway lister and
// returns how many base units it holds. Throws FlowBlockedError when the holder is short.
export async function topUpFundedTokens({ ctx, source, lister, fundedMint, amount, decimals }) {
  const { connection } = ctx.chain;
  const sourceAta = getAssociatedTokenAddressSync(fundedMint, source.publicKey);
  const listerAta = getAssociatedTokenAddressSync(fundedMint, lister.publicKey);
  const held = await retryTransient(() => connection.getTokenAccountBalance(sourceAta, 'finalized')).catch(() => null);
  if (!held || BigInt(held.value.amount) < amount) throw new FlowBlockedError(`Token source holds ${held?.value?.uiAmountString ?? '0'} $RICH; ${amount} base units are needed.`);
  const signature = await retryTransient(() => ctx.chain.sendFinalized([
    createAssociatedTokenAccountIdempotentInstruction(source.publicKey, listerAta, lister.publicKey, fundedMint),
    createTransferCheckedInstruction(sourceAta, fundedMint, listerAta, source.publicKey, amount, decimals)], [source]));
  return { signature, listerAta };
}

export default defineFlow({
  id: 'listing-purchase', status: 'complete', needs: ['FUNDED_E2E_FUNDER_KEY_FILE', `${TOKEN_SOURCE_ENV} (Devnet $RICH holder)`],
  budgetLamports: FLOW_BUDGETS_LAMPORTS['listing-purchase'],
  steps: ['Create a throwaway lister and a fresh SPL mint it owns (the listing target, unlisted)',
    'POST /api/listings/quote for the lister and mint ($300 of $RICH at the verified pool price)',
    'Move exactly the quoted $RICH base units from the token source to the lister',
    'Lister burns the quoted amount with BurnChecked + listing memo; finalize',
    'POST /api/listings with the signature: 201 listed; repeat is idempotent (200)',
    'GET /api/listings and /api/listings/mint/:mint show it; a new quote for the listed mint is refused (409)'],
  pre: async ctx => [await apiCheck(ctx, 'listings-config', '/api/listings/config'), hasEnv(ctx, 'FUNDED_E2E_FUNDER_KEY_FILE'), hasEnv(ctx, TOKEN_SOURCE_ENV)],
  async run(ctx) {
    const source = Keypair.fromSecretKey(bs58.decode((await readFile(ctx.env[TOKEN_SOURCE_ENV], 'utf8')).trim()));
    const lister = ctx.wallets.create('lister'), mintKey = Keypair.generate();
    const wallet = lister.publicKey.toBase58(), mint = mintKey.publicKey.toBase58();
    await ctx.wallets.fund('listing-purchase', 'lister', FLOW_BUDGETS_LAMPORTS['listing-purchase']);
    const rent = await retryTransient(() => getMinimumBalanceForRentExemptMint(ctx.chain.connection));
    const mintSignature = await retryTransient(() => ctx.chain.sendFinalized([
      SystemProgram.createAccount({ fromPubkey: lister.publicKey, newAccountPubkey: mintKey.publicKey, lamports: rent, space: MINT_SIZE, programId: TOKEN_PROGRAM_ID }),
      createInitializeMintInstruction(mintKey.publicKey, 6, lister.publicKey, null)], [lister, mintKey]));

    const quote = expectStatus(await postRetry(ctx, '/api/listings/quote', { mint, payer: wallet }), 201, 'listing quote');
    const fundedMint = new PublicKey(quote.fundedMint), amount = BigInt(quote.amountBaseUnits);
    const fundedInfo = await retryTransient(() => ctx.chain.connection.getAccountInfo(fundedMint, 'finalized'));
    if (!fundedInfo?.owner.equals(TOKEN_PROGRAM_ID)) throw new FlowBlockedError('The $RICH mint is not owned by the SPL Token program.');
    const topUp = await topUpFundedTokens({ ctx, source, lister, fundedMint, amount, decimals: quote.decimals });
    const burnSignature = await retryTransient(() => ctx.chain.sendFinalized([
      new TransactionInstruction({ programId: MEMO_PROGRAM, keys: [], data: Buffer.from(listingMemo(mint), 'utf8') }),
      createBurnCheckedInstruction(topUp.listerAta, fundedMint, lister.publicKey, amount, quote.decimals)], [lister]));

    const listing = { mint, wallet, signature: burnSignature, quoteId: quote.id };
    const created = expectStatus(await postRetry(ctx, '/api/listings', listing), 201, 'create listing');
    const again = expectStatus(await postRetry(ctx, '/api/listings', listing), 200, 'repeat listing');
    const index = expectStatus(await ctx.api.get('/api/listings'), 200, 'listings index');
    const byMint = expectStatus(await ctx.api.get(`/api/listings/mint/${mint}`), 200, 'listing by mint');
    const requote = await postRetry(ctx, '/api/listings/quote', { mint, payer: wallet });
    return { mint, wallet, quote, mintSignature, transferSignature: topUp.signature, burnSignature, created, again, index, byMint, requoteStatus: requote.status };
  },
  async verify(ctx, r) {
    const { created } = r;
    if (created.status !== 'listed' || created.onchainVerified !== true || created.signature !== r.burnSignature || created.mint !== r.mint) throw new Error('Listing record is not a verified listing of the mint.');
    if (created.amountBaseUnits !== r.quote.amountBaseUnits || created.wallet !== r.wallet) throw new Error('Listing record does not carry the quoted burn.');
    if (r.again.signature !== r.burnSignature) throw new Error('Repeating the listing was not idempotent.');
    if (!(r.index.listings || []).some(row => row.mint === r.mint)) throw new Error('GET /api/listings does not include the new listing.');
    const row = r.byMint.listing || r.byMint;
    if (row.mint !== r.mint) throw new Error('GET /api/listings/mint/:mint returned another mint.');
    if (r.requoteStatus !== 409) throw new Error(`A quote for a listed mint expected 409, got ${r.requoteStatus}.`);
    return { mint: r.mint, quoteId: r.quote.id, usd: r.quote.usd, burnedBaseUnits: r.quote.amountBaseUnits, mintSignature: r.mintSignature,
      transferSignature: r.transferSignature, burnSignature: r.burnSignature, metadataStatus: created.metadataStatus };
  },
});
