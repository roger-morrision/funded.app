import test from 'node:test';
import assert from 'node:assert/strict';
import { createAdminEmailVerification } from '../server/admin-email-verification.mjs';

function fixture() {
  let time = Date.parse('2026-12-15T00:00:00Z'), recipient = 'owner@example.invalid';
  const deliveries = [];
  const verifier = createAdminEmailVerification({ env: {}, cluster: 'devnet', origin: () => 'https://app.example.invalid',
    now: () => time, configuration: () => ({ to: recipient }), send: async delivery => { deliveries.push(delivery); } });
  const action = { sessionId: 'owner-session', wallet: 'owner-wallet', method: 'POST',
    path: '/api/admin/withdrawals/prepare', payload: { source: 'treasury', destination: 'owner-wallet', amountLamports: 200000000 } };
  return { action, verifier, deliveries, advance: ms => { time += ms; }, recipient: value => { recipient = value; },
    issue: () => verifier.issue(action), consume: (confirmation, overrides = {}) => verifier.consume({ ...action,
      id: confirmation.id, code: deliveries.at(-1).code, ...overrides }) };
}

test('an admin OTP expires at its original five-minute boundary and cannot authorize a withdrawal', async () => {
  const f = fixture(), confirmation = await f.issue();
  f.advance(300000);
  assert.throws(() => f.consume(confirmation), error => error.status === 403);
});

test('a consumed admin OTP authorizes one exact action and rejects replay', async () => {
  const f = fixture(), confirmation = await f.issue();
  const proof = f.consume(confirmation);
  assert.equal(proof.id, confirmation.id);
  assert.equal(proof.wallet, 'owner-wallet');
  assert.equal(proof.path, '/api/admin/withdrawals/prepare');
  assert.throws(() => f.consume(confirmation), error => error.status === 403);
  assert.equal(f.deliveries.length, 1);
  assert.equal(f.deliveries[0].wallet, undefined);
  assert.equal(f.deliveries[0].payload, undefined);
});

for (const changed of ['recipient', 'amount', 'source', 'path', 'method', 'wallet', 'session']) {
  test(`an admin OTP refuses changed ${changed} authorization`, async () => {
    const f = fixture(), confirmation = await f.issue();
    const overrides = changed === 'wallet' ? { wallet: 'wrong-wallet' }
      : changed === 'session' ? { sessionId: 'wrong-session' }
      : changed === 'path' ? { path: '/api/admin/withdrawals/request' }
      : changed === 'method' ? { method: 'DELETE' }
      : { payload: { ...f.action.payload, [changed === 'recipient' ? 'destination' : changed === 'amount' ? 'amountLamports' : 'source']:
        changed === 'amount' ? 200000001 : 'changed-value' } };
    assert.throws(() => f.consume(confirmation, overrides), error => error.status === 403);
    assert.equal(f.consume(confirmation).id, confirmation.id, 'a rejected mutation cannot change the originally bound action');
  });
}

test('admin OTP mailbox rotation invalidates an earlier delivery', async () => {
  const f = fixture(), confirmation = await f.issue();
  f.recipient('replacement@example.invalid');
  assert.throws(() => f.consume(confirmation), error => error.status === 403);
});

test('five incorrect OTP attempts permanently revoke the confirmation', async () => {
  const f = fixture(), confirmation = await f.issue();
  const wrong = f.deliveries[0].code === '00000000' ? '00000001' : '00000000';
  for (let attempt = 0; attempt < 5; attempt++)
    assert.throws(() => f.consume(confirmation, { code: wrong }), error => error.status === 403);
  assert.throws(() => f.consume(confirmation), error => error.status === 403);
});

test('revoking an admin session invalidates its pending OTP', async () => {
  const f = fixture(), confirmation = await f.issue();
  f.verifier.revoke(f.action.sessionId);
  assert.throws(() => f.consume(confirmation), error => error.status === 403);
});
