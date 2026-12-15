import test from 'node:test';
import assert from 'node:assert/strict';
import { mkdtemp, rm } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { createStore } from '../server/store.mjs';
import { createLedgerRepository } from '../server/postgres/ledger.mjs';
import { createFeeRouterService } from '../server/fee-router-service.mjs';

const data = {
  appTradeReferralQuotes: { quote: { id: 'quote', upline: ['frozen'], feeRaw: '1000' } },
  appTradeReferralReceipts: { quote: { signature: 'original', finalized: true } },
  appTradeReferralPayments: { 'quote:1': { status: 'pending', signature: 'same-signature', signedTransaction: 'same-wire' } },
  appTradeReferralScans: { quote: { status: 'indexing', before: 'checkpoint' } },
};

test('file-store restart preserves frozen quotes, funded receipts, uncertain attempts and backfill checkpoints', async t => {
  const dir = await mkdtemp(join(tmpdir(), 'trade-referrals-store-')); t.after(() => rm(dir, { recursive: true, force: true }));
  const file = join(dir, 'store.json'), first = createStore(file, '');
  await first.update(state => Object.assign(state, structuredClone(data)));
  const restored = await createStore(file, '').read();
  for (const [bucket, expected] of Object.entries(data)) assert.deepEqual(restored[bucket], expected);
});

test('Postgres entity projection registers all four financial and recovery buckets', async () => {
  const rows = new Map(); let locked = false;
  const client = { release() {}, async query(sql, params) {
    if (sql.startsWith('SELECT pg_advisory_xact_lock')) locked = true;
    if (sql.startsWith('SELECT version, last_indexed_at')) return { rows: [{ version: 4 }] };
    if (sql === 'SELECT bucket, entity_key, payload FROM public.state_entities') return { rows: [...rows.values()] };
    if (sql.startsWith('INSERT INTO public.state_entities')) {
      assert.equal(locked, true, 'Financial journal writes use the existing transaction lock.');
      rows.set(`${params[0]}:${params[1]}`, { bucket: params[0], entity_key: params[1], payload: JSON.parse(params[2]) });
    }
    return { rows: [], rowCount: 0 };
  } };
  const pool = { connect: async () => client }, ensureReady = async () => {};
  await createLedgerRepository({ pool, ensureReady }).update(state => Object.assign(state, structuredClone(data)));
  const restored = await createLedgerRepository({ pool, ensureReady }).read();
  for (const [bucket, expected] of Object.entries(data)) assert.deepEqual(restored[bucket], expected);
});

test('active app commissions expose no legacy direct transfer operation', () => {
  const service = createFeeRouterService({ store: {}, solanaCluster: 'devnet', solanaRpcUrl: 'http://not-used.invalid',
    env: { FUNDED_APP_TRADE_REFERRALS_ENABLED: 'true' } });
  assert.equal(service.executeSolPayout, undefined);
  assert.equal(service.reconcileSolPayout, undefined);
  assert.equal(typeof service.referralPayoutKeypair, 'function');
});

test('rolling back quotes cannot restore a legacy direct transfer operation', () => {
  const service = createFeeRouterService({ store: { read: async () => structuredClone(data) }, solanaCluster: 'devnet',
    solanaRpcUrl: 'http://not-used.invalid', env: { FUNDED_APP_TRADE_REFERRALS_ENABLED: 'false' } });
  assert.equal(service.executeSolPayout, undefined);
  assert.equal(service.reconcileSolPayout, undefined);
});
