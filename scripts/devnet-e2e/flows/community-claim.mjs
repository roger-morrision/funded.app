import { defineFlow } from '../flow.mjs';
import { FLOW_BUDGETS_LAMPORTS } from '../budget.mjs';
import { apiCheck } from './common.mjs';

export default defineFlow({
  id: 'community-claim', status: 'blocked', needs: ['curve graduation (about 0.82 SOL buy)', 'Pump migrator auto-migration', 'claim inside the 256-slot prepare window'],
  budgetLamports: FLOW_BUDGETS_LAMPORTS['community-claim'],
  blocked: 'Needs a real Pump curve graduation and migration snapshot, then recipient claims inside a short window; the 300s fast-test window expires before most claims.',
  steps: ['Read the airdrop reserves endpoint (no spend)',
    'NOT automated: graduate a curve, wait for the migration snapshot and prepared root, claim as an eligible wallet, reject duplicate/ineligible/expired claims',
    'Read-only re-check of past drops: node scripts/verify-devnet-community-records.mjs in the app container'],
  pre: async ctx => [await apiCheck(ctx, 'airdrop-reserves', '/api/airdrops/reserves', () => true)],
});
