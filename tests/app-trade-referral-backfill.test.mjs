import test from 'node:test';
import assert from 'node:assert/strict';
import { Keypair, TransactionInstruction, PublicKey } from '@solana/web3.js';
import bs58 from 'bs58';
import {createHash} from 'node:crypto';
import { createAppTradeReferralBackfill, assertAppTradeReferralCoverage, appTradeReferralQuoteHash } from '../server/app-trade-referral-backfill.mjs';
import { SOLANA_GENESIS } from '../solana-network.js';

const start = 1796688000, trader = Keypair.generate().publicKey.toBase58();
const quote = { id: 'fee_1', cluster: 'devnet', trader, mint: Keypair.generate().publicKey.toBase58(),
  side: 'buy', quoteMint: 'So11111111111111111111111111111111111111112', quoteDecimals: 9,
  quoteAmountRaw: '1000000000', feeRaw: '10000000', treasuryRaw: '9900000', referralRaw: '100000',
  treasury: Keypair.generate().publicKey.toBase58(), referralVault: Keypair.generate().publicKey.toBase58(),
  upline: [Keypair.generate().publicKey.toBase58()], levels: [], policy: {}, policyRevision: 1,
  createdAt: new Date(start * 1000).toISOString(), expiresAt: new Date((start + 300) * 1000).toISOString() };
test('quote coverage hash survives PostgreSQL jsonb object-key ordering but binds every amount and array position',()=>{
 const reorder=value=>Array.isArray(value)?value.map(reorder):value&&typeof value==='object'
  ?Object.fromEntries(Object.entries(value).reverse().map(([key,item])=>[key,reorder(item)])):value;
 const original={...quote,levels:[{level:1,recipient:trader,amountRaw:'2'},{level:2,recipient:trader,amountRaw:'1'}]};
 assert.equal(appTradeReferralQuoteHash(original),appTradeReferralQuoteHash(reorder(original)));
 assert.notEqual(appTradeReferralQuoteHash(original),appTradeReferralQuoteHash({...original,feeRaw:'1'}));
 assert.notEqual(appTradeReferralQuoteHash(original),appTradeReferralQuoteHash({...original,levels:[...original.levels].reverse()}));
});
function fixture(pages) {
  const state = { appTradeReferralQuotes: { fee_1: structuredClone(quote) } }, calls = [], recorded = [];
  const store = { read: async () => structuredClone(state), update: async fn => fn(state) };
  const connection = { getGenesisHash: async () => SOLANA_GENESIS.devnet, getSlot: async () => 100,
    getBlockTime: async () => start + 1000, getSignaturesForAddress: async (_key, options) => { calls.push(options); return pages.shift() || []; },
    getTransaction: async signature => ({ slot: 99, blockTime: start + 1, meta: { err: null }, transaction: {
      signatures: [signature], message: { accountKeys: [new PublicKey('MemoSq4gqABAXKb96qnH8TysNcWxMyWCqXgDLGmfcHr')],
        instructions: [{ programIdIndex: 0, data: bs58.encode(Buffer.from('app-trade-referrals:fee_1')) }] } } }) };
  const service = { record: async ({ quoteId, signature }) => { recorded.push(signature); state.appTradeReferralReceipts ||= {};
    state.appTradeReferralReceipts[quoteId] = { quote: state.appTradeReferralQuotes[quoteId], signature, finalized: true }; } };
  return { state, store, connection, service, calls, recorded };
}

test('missed browser receipts are recovered from finalized quote-memo history exactly once', async () => {
  const f = fixture([[{ signature: 'paid', slot: 99, blockTime: start + 1, err: null, confirmationStatus: 'finalized' }]]);
  const worker = createAppTradeReferralBackfill({ ...f, cluster: 'devnet', enabled: true, now: () => (start + 1000) * 1000 });
  await worker.tick(); await worker.tick();
  assert.deepEqual(f.recorded, ['paid']);
  assertAppTradeReferralCoverage({ state: f.state, cluster: 'devnet', window: { start, end: start + 86400 } });
});

test('a complete finalized empty scan proves no payment; an RPC gap never does', async () => {
  const f = fixture([[]]);
  assert.throws(() => assertAppTradeReferralCoverage({ state: f.state, cluster: 'devnet', window: { start, end: start + 86400 } }), /indexing|coverage/i);
  const worker = createAppTradeReferralBackfill({ ...f, cluster: 'devnet', enabled: true }); await worker.tick();
  assertAppTradeReferralCoverage({ state: f.state, cluster: 'devnet', window: { start, end: start + 86400 } });
  f.state.appTradeReferralQuotes.fee_1.feeRaw = '999';
  assert.throws(() => assertAppTradeReferralCoverage({ state: f.state, cluster: 'devnet', window: { start, end: start + 86400 } }), /indexing|coverage/i);
  const unavailable = fixture([]); unavailable.connection.getSignaturesForAddress = async () => { throw Error('RPC unavailable'); };
  const pending = createAppTradeReferralBackfill({ ...unavailable, cluster: 'devnet', enabled: true, logger: { error() {} } });
  await pending.tick();
  assert.throws(() => assertAppTradeReferralCoverage({ state: unavailable.state, cluster: 'devnet', window: { start, end: start + 86400 } }), /indexing|coverage/i);
});
test('completed scans with legacy ordered quote hashes are reverified under canonical identity',async()=>{
 const f=fixture([[]]),oldHash=createHash('sha256').update(JSON.stringify(quote)).digest('hex');
 assert.notEqual(oldHash,appTradeReferralQuoteHash(quote));
 f.state.appTradeReferralScans={fee_1:{status:'complete',quoteHash:oldHash,cutoffSlot:100,throughBlockTime:start+1000}};
 await createAppTradeReferralBackfill({...f,cluster:'devnet',enabled:true}).tick();
 assert.equal(f.calls.length,1);
 assert.equal(f.state.appTradeReferralScans.fee_1.status,'complete');
 assert.equal(f.state.appTradeReferralScans.fee_1.quoteHash,appTradeReferralQuoteHash(quote));
 assertAppTradeReferralCoverage({state:f.state,cluster:'devnet',window:{start,end:start+86400}});
});

test('backfill never scans Mainnet or closes a quote before its expiry is finalized', async () => {
  const f = fixture([[]]); f.connection.getBlockTime = async () => start + 10;
  await createAppTradeReferralBackfill({ ...f, cluster: 'devnet', enabled: true }).tick(); assert.equal(f.calls.length, 0);
  await createAppTradeReferralBackfill({ ...f, cluster: 'mainnet-beta', enabled: true }).tick(); assert.equal(f.calls.length, 0);
});

test('malformed or non-finalized checkpoints cannot certify missing receipts', () => {
  const state = { appTradeReferralQuotes: { fee_1: quote }, appTradeReferralScans: {} };
  const base = { status: 'complete', quoteHash: appTradeReferralQuoteHash(quote), throughBlockTime: start + 1000, cutoffSlot: 100 };
  for (const change of [{ throughBlockTime: undefined }, { throughBlockTime: NaN }, { cutoffSlot: 0 }, { cutoffSlot: undefined }]) {
    state.appTradeReferralScans.fee_1 = { ...base, ...change };
    assert.throws(() => assertAppTradeReferralCoverage({ state, cluster: 'devnet', window: { start, end: start + 86400 } }), /indexing|coverage/i);
  }
});

test('quote clock-skew allowance keeps midnight trades in prior-day coverage', () => {
  const q = { ...quote, createdAt: new Date((start + 86400) * 1000 + 500).toISOString(), expiresAt: new Date((start + 86700) * 1000 + 500).toISOString() };
  assert.throws(() => assertAppTradeReferralCoverage({ state: { appTradeReferralQuotes: { fee_1: q } }, cluster: 'devnet',
    window: { start, end: start + 86400 } }), /indexing|coverage/i);
});

test('a memo-only invalid receipt cannot poison later quotes or snapshot coverage', async () => {
  const bad = { signature: 'not-a-trade', slot: 99, blockTime: start + 1, err: null, confirmationStatus: 'finalized' };
  const good = { ...bad, signature: 'paid' };
  const f = fixture([[bad], [good]]);
  f.state.appTradeReferralQuotes.fee_2 = { ...quote, id: 'fee_2' };
  const original = f.connection.getTransaction;
  f.connection.getTransaction = async signature => {
    const tx = await original(signature);
    if (signature === 'paid') tx.transaction.message.instructions[0].data = bs58.encode(Buffer.from('app-trade-referrals:fee_2'));
    return tx;
  };
  const record = f.service.record;
  f.service.record = async input => {
    if (input.signature === 'not-a-trade') throw Object.assign(Error('No actual trade.'), { status: 409, code: 'INVALID_APP_TRADE_REFERRAL_RECEIPT' });
    return record(input);
  };
  await createAppTradeReferralBackfill({ ...f, cluster: 'devnet', enabled: true, logger: { error() {} } }).tick();
  assert.deepEqual(f.recorded, ['paid']);
  assert.equal(f.state.appTradeReferralScans.fee_1.status, 'complete');
  assertAppTradeReferralCoverage({ state: f.state, cluster: 'devnet', window: { start, end: start + 86400 } });
});
