import { defineFlow } from '../flow.mjs';
import { FLOW_BUDGETS_LAMPORTS } from '../budget.mjs';
import { apiCheck } from './common.mjs';

export default defineFlow({
  id: 'launch-promotion', status: 'partial', needs: ['funder wallet holding RICH/funded Devnet tokens', 'POST /api/launch-tier-quote burn quote shape'],
  budgetLamports: FLOW_BUDGETS_LAMPORTS['launch-promotion'],
  blocked: 'Promotion launches burn RICH tokens first. The driver has no RICH funding step and the tier-quote to launchBurn mapping is not automated; use prepareFundedLaunchBurn in launch-flow.js.',
  steps: ['Check the service fees expose Pro and Premier burn targets (read-only)',
    'NOT automated: fund RICH, fetch the burn quote, burn, then launch with launchBurn and verify supply/balance reductions and cancelled-creation recovery'],
  pre: async ctx => [await apiCheck(ctx, 'tier-targets', '/api/health', d => Boolean(d.launchPolicy?.burnUsdTargets?.pro))],
});
