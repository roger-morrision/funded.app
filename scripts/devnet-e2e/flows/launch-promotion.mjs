import { readFile } from 'node:fs/promises';
import { Keypair, PublicKey } from '@solana/web3.js';
import { TOKEN_PROGRAM_ID, getMint } from '@solana/spl-token';
import bs58 from 'bs58';
import { defineFlow } from '../flow.mjs';
import { FLOW_BUDGETS_LAMPORTS } from '../budget.mjs';
import { freshLaunch } from '../launch-support.mjs';
import { apiCheck, hasEnv } from './common.mjs';
import { topUpFundedTokens } from './listing-purchase.mjs';

const TOKEN_SOURCE_ENV = 'FUNDED_E2E_TOKEN_SOURCE_KEY_FILE';
const TIER = 'pro'; // cheapest paid tier

export default defineFlow({
  id: 'launch-promotion', status: 'complete', needs: ['FUNDED_E2E_FUNDER_KEY_FILE', `${TOKEN_SOURCE_ENV} (Devnet $RICH holder)`],
  budgetLamports: FLOW_BUDGETS_LAMPORTS['launch-promotion'],
  steps: [`POST /api/launch-tier-quote for a ${TIER} launch by a throwaway creator`,
    'Move exactly the quoted $RICH from the Devnet holder to the creator',
    'Burn the quoted $RICH (confirmed before coin creation), then launch the V3 coin with the promotion agency selection',
    'Register with the signed creatorLaunchBurn and verify the burn receipt, $RICH supply reduction and the creator balance'],
  pre: async ctx => [
    await apiCheck(ctx, 'tier-quote', '/api/launch-tier-quote', d => Number.isSafeInteger(d.amounts?.[TIER]) && d.amounts[TIER] > 0),
    hasEnv(ctx, 'FUNDED_E2E_FUNDER_KEY_FILE'), hasEnv(ctx, TOKEN_SOURCE_ENV),
  ],
  async run(ctx) {
    const source = Keypair.fromSecretKey(bs58.decode((await readFile(ctx.env[TOKEN_SOURCE_ENV], 'utf8')).trim()));
    let funded = null;
    const fund = async ({ payer, tierQuote }) => {
      const fundedMint = new PublicKey(tierQuote.fundedMint);
      const mint = await getMint(ctx.chain.connection, fundedMint, 'finalized', TOKEN_PROGRAM_ID);
      const amount = BigInt(tierQuote.amountTokens) * 10n ** BigInt(mint.decimals);
      const topUp = await topUpFundedTokens({ ctx, source, lister: payer, fundedMint, amount, decimals: mint.decimals });
      funded = { fundedMint: tierQuote.fundedMint, amount: String(amount), supplyBefore: String(mint.supply), signature: topUp.signature, ata: topUp.listerAta.toBase58() };
    };
    const launch = await freshLaunch(ctx, 'launch-promotion', { tag: 'promo', promotion: { tier: TIER, fund } });
    ctx.state.launch = launch;
    return { ...launch, funded };
  },
  async verify(ctx, r) {
    const { connection } = ctx.chain;
    const receipt = r.launchBurnReceipt, reg = r.registered;
    if (!receipt?.verified || receipt.amountBaseUnits !== r.funded.amount || receipt.mint !== r.funded.fundedMint)
      throw new Error('Promotion burn receipt does not match the quoted amount.');
    if (reg.onchainVerified !== true) throw new Error('Registration is not on-chain verified.');
    const claim = reg.creatorLaunchBurn || reg.promotion || null;
    if (!claim || claim.tier !== TIER) throw new Error(`Registered launch does not carry the ${TIER} promotion: ${JSON.stringify(claim)?.slice(0, 200)}`);
    const mint = await getMint(connection, new PublicKey(r.funded.fundedMint), 'finalized', TOKEN_PROGRAM_ID);
    if (mint.supply > BigInt(r.funded.supplyBefore) - BigInt(r.funded.amount)) throw new Error('$RICH supply did not fall by the burned amount.');
    const left = await connection.getTokenAccountBalance(new PublicKey(r.funded.ata), 'finalized').then(b => b.value.amount).catch(() => '0');
    if (left !== '0') throw new Error(`Creator still holds ${left} $RICH base units after the burn.`);
    return { mint: r.mint, tier: TIER, burnedBaseUnits: r.funded.amount, burnSignature: receipt.signature, launchSignature: r.signature,
      richSupplyBefore: r.funded.supplyBefore, richSupplyAfter: String(mint.supply), registeredPromotion: { tier: claim.tier, status: claim.status ?? null } };
  },
});
