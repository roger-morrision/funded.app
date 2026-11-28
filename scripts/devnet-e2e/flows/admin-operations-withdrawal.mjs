import { defineFlow } from '../flow.mjs';
import { FLOW_BUDGETS_LAMPORTS } from '../budget.mjs';
import { apiCheck } from './common.mjs';

export default defineFlow({
  id: 'admin-operations-withdrawal', status: 'blocked', needs: ['allowlisted admin wallet signature', 'single-use email code delivered to the admin mailbox'],
  budgetLamports: FLOW_BUDGETS_LAMPORTS['admin-operations-withdrawal'],
  blocked: 'Sign-in needs the allowlisted admin wallet and an emailed one-time code; a human must perform it. The driver never handles admin keys or mail credentials.',
  steps: ['Check the admin routes respond (read-only, unauthenticated)',
    'NOT automated: sign in, request the Operations withdrawal, confirm the email code, then verify exact treasury debit, fee, credit, audit receipt, destination tampering and duplicate rejection',
    'Read-only re-check of stored withdrawals: node scripts/verify-admin-withdrawal-store.mjs'],
  pre: async ctx => [await apiCheck(ctx, 'public-api', '/api/health', d => d.ok === true)],
});
