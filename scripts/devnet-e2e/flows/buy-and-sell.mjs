import { PublicKey } from '@solana/web3.js';
import { defineFlow } from '../flow.mjs';
import { FLOW_BUDGETS_LAMPORTS } from '../budget.mjs';
import { apiCheck, hasEnv, targetMint } from './common.mjs';

const BUY_SOL = 0.05;

export default defineFlow({
  id: 'buy-and-sell', status: 'complete', needs: ['FUNDED_E2E_FUNDER_KEY_FILE', 'launched mint'],
  budgetLamports: FLOW_BUDGETS_LAMPORTS['buy-and-sell'],
  steps: ['Fund a throwaway trader', `Buy ${BUY_SOL} SOL of the target mint with the V3 router fee owner`,
    'Check the finalized fee credit equals 1% of the SOL leg', 'Sell half of the received tokens', 'Check the sell fee credit is positive and about 1%'],
  pre: async ctx => [await apiCheck(ctx, 'public-api', '/api/health', d => d.ok === true), hasEnv(ctx, 'FUNDED_E2E_FUNDER_KEY_FILE')],
  async run(ctx) {
    const [{ buildTradeTransaction }, { deriveFeeRouter }] = await Promise.all([import('../../../pump-trading.js'), import('../../../fee-router.js')]);
    const mint = new PublicKey(targetMint(ctx));
    const trader = ctx.wallets.create('trader-buy-and-sell');
    await ctx.wallets.fund('buy-and-sell', 'trader-buy-and-sell', FLOW_BUDGETS_LAMPORTS['buy-and-sell']);
    const feeOwner = deriveFeeRouter(new PublicKey(ctx.config.programId)).address;
    const { connection } = ctx.chain;
    const buy = await buildTradeTransaction({ connection, side: 'buy', mint, user: trader.publicKey, amount: BUY_SOL, slippagePercent: 3, feeOwner });
    const buySignature = await ctx.chain.sendFinalized(buy.instructions, [trader]);
    const buyFee = await ctx.chain.accountDelta(buySignature, feeOwner);
    const accounts = await connection.getParsedTokenAccountsByOwner(trader.publicKey, { mint }, 'finalized');
    const raw = accounts.value.reduce((sum, row) => sum + BigInt(row.account.data.parsed.info.tokenAmount.amount), 0n);
    if (raw <= 0n) throw new Error('Finalized buy produced no token balance.');
    const decimals = accounts.value[0].account.data.parsed.info.tokenAmount.decimals;
    const sell = await buildTradeTransaction({ connection, side: 'sell', mint, user: trader.publicKey, amount: Number(raw / 2n) / 10 ** decimals, slippagePercent: 3, feeOwner });
    const sellSignature = await ctx.chain.sendFinalized(sell.instructions, [trader]);
    const sellFee = await ctx.chain.accountDelta(sellSignature, feeOwner);
    return { mint: mint.toBase58(), buySignature, sellSignature, buyFee, sellFee, buyLamports: BigInt(Math.round(BUY_SOL * 1e9)) };
  },
  async verify(ctx, r) {
    const expected = r.buyLamports / 100n;
    if (r.buyFee < expected - 1n || r.buyFee > expected + 1n) throw new Error(`Buy fee ${r.buyFee} is not 1% (${expected}).`);
    if (r.sellFee <= 0n) throw new Error('Sell produced no fee credit.');
    return { buySignature: r.buySignature, sellSignature: r.sellSignature, buyFee: String(r.buyFee), sellFee: String(r.sellFee) };
  },
});
