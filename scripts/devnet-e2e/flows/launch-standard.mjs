import { defineFlow } from '../flow.mjs';
import { FLOW_BUDGETS_LAMPORTS } from '../budget.mjs';
import { freshLaunch } from '../launch-support.mjs';
import { apiCheck, hasEnv } from './common.mjs';

export default defineFlow({
  id: 'launch-standard', status: 'complete', needs: ['FUNDED_E2E_FUNDER_KEY_FILE'],
  budgetLamports: FLOW_BUDGETS_LAMPORTS['launch-standard'],
  steps: ['Fund a throwaway creator wallet', 'Fetch V3 launch config, reserve config and service fee quote',
    'Create the Pump coin plus mint router with a 30M-token community reserve', 'Sign and register the launch policy',
    'Verify registration and chain receipt'],
  pre: async ctx => [
    await apiCheck(ctx, 'v3-launch-config-ready', '/api/v3-launch-config', d => d.ready === true),
    await apiCheck(ctx, 'reserve-config', '/api/launch-reserve-config', d => d.cluster === 'devnet'),
    await apiCheck(ctx, 'service-fees', '/api/service-fees', d => Boolean(d.hash)),
    hasEnv(ctx, 'FUNDED_E2E_FUNDER_KEY_FILE'),
  ],
  async run(ctx) {
    const launch = await freshLaunch(ctx, 'launch-standard');
    ctx.state.launch = launch;
    return launch;
  },
  async verify(ctx, launch) {
    const reg = launch.registered;
    if (reg.onchainVerified !== true) throw new Error('Registration is not on-chain verified.');
    if (reg.pumpFeeRoute?.scope !== 'per-mint-v3') throw new Error('Fee route is not per-mint V3.');
    if (reg.communityReserve?.verified !== true || String(reg.communityReserve.fundedTokens) !== '30000000') throw new Error('Community reserve does not match.');
    const status = await ctx.chain.connection.getSignatureStatus(launch.signature, { searchTransactionHistory: true });
    if (status.value?.confirmationStatus !== 'finalized' || status.value.err) throw new Error('Launch transaction is not finalized.');
    return { mint: launch.mint, signature: launch.signature, router: launch.router };
  },
});
