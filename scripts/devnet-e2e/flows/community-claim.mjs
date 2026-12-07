import { PublicKey, SendTransactionError } from '@solana/web3.js';
import { mkdir, writeFile } from 'node:fs/promises';
import bs58 from 'bs58';
import { defineFlow } from '../flow.mjs';
import { FLOW_BUDGETS_LAMPORTS } from '../budget.mjs';
import { freshLaunch } from '../launch-support.mjs';
import { pollUntil } from '../poll.mjs';
import { apiCheck, hasEnv } from './common.mjs';

const GRADUATOR = 'graduator-community-claim';
const GRADUATOR_LAMPORTS = 940_000_000n; // ~0.85 SOL completes a fresh Devnet curve, plus fees and slippage

export const retryableSellBack = error => error instanceof SendTransactionError
  && /^Simulation failed\.[\s\S]*Blockhash not found/i.test(error.message);

export async function communityCycle(work, sellBack) {
  let result, recovery;
  try { result = await work(); }
  finally { recovery = await sellBack(); }
  return { ...result, sellBack: recovery };
}

async function reserveRow(ctx, mint) {
  const r = await ctx.api.get(`/api/airdrops/reserves?mint=${encodeURIComponent(mint)}`);
  if (!r.ok) throw new Error(`Airdrop reserves returned HTTP ${r.status}.`);
  return (r.data?.reserves || []).find(row => row.mint === mint) || null;
}

// Buys until the bonding curve reports complete (Pump then migrates it to PumpSwap).
async function graduate(ctx, mint, buyer, feeOwner) {
  const { buildTradeTransaction, fetchBondingCurveSnapshot } = await import('../../../pump-trading.js');
  const { connection } = ctx.chain;
  const signatures = [];
  for (let i = 0; i < 4; i += 1) {
    const curve = await fetchBondingCurveSnapshot({ connection, mint });
    if (curve.complete) return { signatures, curve };
    const need = curve.virtualQuoteReservesSol * curve.realTokenReserves / Math.max(1e-9, curve.virtualTokenReserves - curve.realTokenReserves);
    const amount = Math.ceil((need * 1.03 + 0.002) * 1e4) / 1e4;
    const buy = await buildTradeTransaction({ connection, side: 'buy', mint, user: buyer.publicKey, amount, slippagePercent: 5, feeOwner });
    signatures.push(await ctx.chain.sendFinalized(buy.instructions, [buyer]));
  }
  const curve = await fetchBondingCurveSnapshot({ connection, mint });
  if (!curve.complete) throw new Error(`Curve did not complete after ${signatures.length} buys (${curve.progressPercent.toFixed(1)}%).`);
  return { signatures, curve };
}

export default defineFlow({
  id: 'community-claim', status: 'complete', needs: ['FUNDED_E2E_FUNDER_KEY_FILE', 'about 1.2 SOL (about 0.6 SOL returns from the sell-back)'],
  budgetLamports: FLOW_BUDGETS_LAMPORTS['community-claim'],
  steps: ['Launch a V3 coin with its 30M-token community reserve', 'Buy until the Pump curve completes (graduation)',
    'Wait (read-only) for Pump migration, the server snapshot and the automatic community drop delivery',
    'Verify the drop: migration snapshot basis, verified root, every eligible wallet delivered and nothing left unclaimed',
    'Sell the graduating wallet\'s tokens back into the PumpSwap pool to recover most of the SOL'],
  pre: async ctx => [await apiCheck(ctx, 'airdrop-reserves', `/api/airdrops/reserves?mint=${PublicKey.default.toBase58()}`, d => Array.isArray(d.reserves)), hasEnv(ctx, 'FUNDED_E2E_FUNDER_KEY_FILE')],
  async run(ctx) {
    const { deriveFeeRouter } = await import('../../../fee-router.js');
    const launch = await freshLaunch(ctx, 'community-claim', { tag: 'comm' });
    ctx.state.launch = launch;
    const mint = new PublicKey(launch.mint);
    const buyer = ctx.wallets.create(GRADUATOR);
    await ctx.wallets.fund('community-claim', GRADUATOR, GRADUATOR_LAMPORTS);
    const feeOwner = deriveFeeRouter(new PublicKey(ctx.config.programId)).address;
    return communityCycle(async () => {
      const graduation = await graduate(ctx, mint, buyer, feeOwner);
      const drop = await pollUntil(ctx, async () => {
        const row = await reserveRow(ctx, launch.mint);
        const info = row && { status: row.status, claimPreparation: row.claimPreparation, leafCount: row.leafCount, claimed: row.claimedWalletCount, remaining: row.remainingBaseUnits };
        const delivered = row?.snapshotBasis === 'pump-migration' && row.leafCount > 0 && row.claimedWalletCount === row.leafCount;
        return delivered || row?.status === 'drop-closed' ? { done: true, value: row } : { done: false, info };
      }, { label: `community drop delivery for ${launch.mint}` });
      return { mint: launch.mint, launchSignature: launch.signature, graduationSignatures: graduation.signatures, drop };
    }, async () => {
      try {
        const { buildTradeTransaction } = await import('../../../pump-trading.js');
        const accounts = await ctx.chain.connection.getParsedTokenAccountsByOwner(buyer.publicKey, { mint }, 'finalized');
        const raw = accounts.value.reduce((sum, row) => sum + BigInt(row.account.data.parsed.info.tokenAmount.amount), 0n);
        if (raw > 0n) {
          // A preflight blockhash rejection proves this send was refused.
          let lastError;
          for (let attempt = 0; attempt < 4; attempt += 1) {
            try {
              const sell = await buildTradeTransaction({ connection: ctx.chain.connection, side: 'sell', mint, user: buyer.publicKey, amount: Number(raw) / 1e6, slippagePercent: 10, feeOwner });
              return { signature: await ctx.chain.sendFinalized(sell.instructions, [buyer]) };
            } catch (error) {
              lastError = error;
              if (!retryableSellBack(error)) throw error;
              await (ctx.sleep || (ms => new Promise(resolve => setTimeout(resolve, ms))))(3_000);
            }
          }
          throw lastError;
        }
        return { noTokens: true };
      } catch (error) {
        const directory = '.secrets/e2e-run/recovery';
        const file = `${directory}/community-${launch.mint}.key`;
        await mkdir(directory, { recursive: true });
        await writeFile(file, bs58.encode(buyer.secretKey), { mode: 0o600, flag: 'wx' });
        throw new Error(`Community sell-back failed: ${String(error.message || error).slice(0, 200)}; recovery key saved in ${file}.`);
      }
    });
  },
  async verify(ctx, r) {
    if (!r.sellBack?.signature) throw new Error('Community cycle has no finalized sell-back payment.');
    const d = r.drop;
    if (d.verified !== true || d.snapshotBasis !== 'pump-migration') throw new Error(`Drop is not a verified migration snapshot: ${JSON.stringify(d).slice(0, 300)}`);
    if (!(d.leafCount > 0) || d.claimedWalletCount !== d.leafCount) throw new Error(`Delivered ${d.claimedWalletCount} of ${d.leafCount} wallets.`);
    if (!/^[a-f0-9]{64}$/.test(String(d.merkleRoot)) || !d.dropOpeningSignature) throw new Error('Drop root or opening signature is missing.');
    const dust = BigInt(d.totalBaseUnits) - BigInt(d.claimedBaseUnits);
    if (dust < 0n || dust > BigInt(d.leafCount)) throw new Error(`Claimed ${d.claimedBaseUnits} of ${d.totalBaseUnits}; more than rounding dust is undelivered.`);
    return { mint: r.mint, migrationSlot: d.migrationSlot, merkleRoot: d.merkleRoot, openingSignature: d.dropOpeningSignature,
      wallets: d.leafCount, delivered: d.claimedWalletCount, totalBaseUnits: d.totalBaseUnits, claimedBaseUnits: d.claimedBaseUnits,
      roundingDustBaseUnits: String(dust), graduationSignatures: r.graduationSignatures, sellBack: r.sellBack };
  },
});
