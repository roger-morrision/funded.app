import { defineFlow, FlowScheduledError } from '../flow.mjs';
import { FLOW_BUDGETS_LAMPORTS } from '../budget.mjs';
import { freshLaunch } from '../launch-support.mjs';
import { hasEnv } from './common.mjs';

const LOCK_SECONDS = 300;

export default defineFlow({
  id: 'developer-unlock', status: 'partial', needs: ['FUNDED_E2E_FUNDER_KEY_FILE'],
  budgetLamports: FLOW_BUDGETS_LAMPORTS['developer-unlock'],
  steps: [`Launch with a ${LOCK_SECONDS}s developer lock (Devnet build minimum)`, 'Record the unlock time as a scheduled step',
    'MANUAL, not yet automated: submit an early release and expect rejection; after the lock, release once and confirm only the original beneficiary is paid and a repeat fails'],
  pre: async ctx => [hasEnv(ctx, 'FUNDED_E2E_FUNDER_KEY_FILE')],
  async run(ctx) {
    const launch = await freshLaunch(ctx, 'developer-unlock', { lockSeconds: LOCK_SECONDS, tag: 'unlock' });
    ctx.state.launch = launch;
    const dueAt = new Date(Date.parse(launch.launchedAt) + LOCK_SECONDS * 1000).toISOString();
    throw new FlowScheduledError('Launched with a 300s lock; release steps are not automated yet.', dueAt,
      { mint: launch.mint, creator: launch.creator, signature: launch.signature });
  },
});
