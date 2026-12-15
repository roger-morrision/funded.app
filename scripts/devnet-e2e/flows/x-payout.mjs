import { defineFlow } from '../flow.mjs';
import { FLOW_BUDGETS_LAMPORTS } from '../budget.mjs';
import { apiCheck, hasEnv } from './common.mjs';

export default defineFlow({
  id: 'x-payout', status: 'blocked', needs: ['consenting real X account (X_TEST_HANDLE)', 'X OAuth session for that account', 'X credentials on the app'],
  budgetLamports: FLOW_BUDGETS_LAMPORTS['x-payout'],
  blocked: 'Requires a real X identity verification and wallet binding by the account owner; it cannot be automated with throwaway wallets. A new verified V3 source and finalized funding are required.',
  steps: ['Check the X fee route reports ready (read-only)',
    'NOT automated: create an X-share launch for the handle, collect and settle, claim as the verified identity, reject a wrong identity, repeat the claim'],
  pre: async ctx => [await apiCheck(ctx, 'x-fee-status', '/api/x-fee/status', d => d.ready === true), hasEnv(ctx, 'X_TEST_HANDLE')],
});
