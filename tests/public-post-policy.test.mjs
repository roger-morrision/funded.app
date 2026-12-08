import test from 'node:test';
import assert from 'node:assert/strict';
import { publicPostAllowed } from '../server/public-post-policy.mjs';

test('public POST dispatch admits exact new referral routes while retaining wallet/session checks in handlers', () => {
  const context = { paths: new Set(['/api/trades/finalized']), walletSignedV3: path => path === '/signed-v3' };
  for (const path of ['/api/trades/finalized', '/signed-v3', '/api/trade-referrals/quote', '/api/trade-referrals/record',
    '/api/trade-referrals/claims/00000000-0000-4000-8000-000000000000/3']) assert.equal(publicPostAllowed(path, context), true);
  for (const path of ['/api/admin/withdrawals/prepare', '/api/trade-referrals/claims', '/api/trade-referrals/claims/arbitrary/1',
    '/api/trade-referrals/claims/00000000-0000-4000-8000-000000000000/4', '/api/trade-referrals/quote/extra'])
    assert.equal(publicPostAllowed(path, context), false);
});
