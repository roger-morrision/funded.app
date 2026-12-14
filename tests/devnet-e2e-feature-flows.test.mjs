import test from 'node:test';
import assert from 'node:assert/strict';
import { Keypair, SendTransactionError } from '@solana/web3.js';
import bs58 from 'bs58';
import nacl from 'tweetnacl';
import { retryTransient } from '../scripts/devnet-e2e/retry.mjs';
import { cookieFrom, expectStatus, signStatement } from '../scripts/devnet-e2e/flows/feature-support.mjs';
import { assertNoInventedPayout } from '../scripts/devnet-e2e/flows/referral-lifecycle.mjs';
import { buildBoostPayment } from '../scripts/devnet-e2e/flows/boost-purchase.mjs';
import { isRefusal } from '../scripts/devnet-e2e/flows/airdrop-claims.mjs';
import { createApi } from '../scripts/devnet-e2e/api.mjs';
import { decodeBoostPayment } from '../server/boost-payment-journal.mjs';
import { boostMemo } from '../boost-offer.js';
import communityClaim, { communityCycle, retryableSellBack } from '../scripts/devnet-e2e/flows/community-claim.mjs';
import holderRewards from '../scripts/devnet-e2e/flows/holder-rewards.mjs';

test('sell-back retries only an explicit preflight blockhash rejection', () => {
  const rejected = new SendTransactionError({ action: 'simulate', signature: '', transactionMessage: 'Blockhash not found', logs: [] });
  assert.equal(retryableSellBack(rejected), true);
  assert.equal(retryableSellBack(new SendTransactionError({ action: 'send', signature: 'sent', transactionMessage: 'Blockhash not found' })), false);
  for (const message of ['confirmation timed out', 'fetch failed', '429', 'block height exceeded', 'Blockhash not found'])
    assert.equal(retryableSellBack(new Error(message)), false);
});

test('community cycle sells back even when drop observation fails', async () => {
  let sold = 0;
  const timeout = new Error('drop timed out');
  await assert.rejects(communityCycle(async () => { throw timeout; }, async () => { sold++; return { signature: 'sell' }; }), error => error === timeout);
  assert.equal(sold, 1);
  await assert.rejects(communityCycle(async () => ({ drop: {} }), async () => { throw new Error('sell failed'); }), /sell failed/);
  assert.deepEqual(await communityCycle(async () => ({ drop: 'delivered' }), async () => ({ signature: 'sell' })),
    { drop: 'delivered', sellBack: { signature: 'sell' } });
});

test('community preflight scopes reserve reads to avoid scanning all live launches', async () => {
  const paths = [];
  const checks = await communityClaim.preconditions({ commonChecks: [], env: { FUNDED_E2E_FUNDER_KEY_FILE: 'test' },
    api: { get: async path => { paths.push(path); return { ok: true, status: 200, data: { reserves: [] } }; } } });
  assert(checks.every(check => check.ok));
  assert(paths[0].startsWith('/api/airdrops/reserves?mint='));
});

test('retryTransient backs off on 429 and rethrows other errors immediately', async () => {
  const sleeps = []; let calls = 0;
  const flaky = async () => { calls++; if (calls < 3) throw new Error('429 Too Many Requests'); return 'ok'; };
  assert.equal(await retryTransient(flaky, { baseMs: 100, sleep: async ms => sleeps.push(ms) }), 'ok');
  assert.deepEqual(sleeps, [100, 200]);
  calls = 0;
  await assert.rejects(retryTransient(async () => { calls++; throw new Error('invalid account'); }, { sleep: async () => {} }), /invalid account/);
  assert.equal(calls, 1);
  await assert.rejects(retryTransient(async () => { throw new Error('429'); }, { tries: 2, sleep: async () => {} }), /429/);
});

test('signStatement signs the statement for the wallet and cookieFrom reads the session cookie', () => {
  const kp = Keypair.generate();
  assert(nacl.sign.detached.verify(new TextEncoder().encode('hello'), bs58.decode(signStatement(kp, 'hello')), kp.publicKey.toBytes()));
  assert.equal(cookieFrom(['other=1; Path=/', 'funded_referral_session=abc%20; HttpOnly; Secure'], 'funded_referral_session'), 'funded_referral_session=abc%20');
  assert.equal(cookieFrom([], 'x'), null);
  assert.throws(() => expectStatus({ status: 500, data: { error: 'x' } }, [200, 201], 'step'), /expected HTTP 200\/201, got 500/);
});

test('api client carries cookies and exposes Set-Cookie without leaking the token on public reads', async () => {
  const seen = [];
  const fetchImpl = async (url, init = {}) => { seen.push(init.headers || {}); return { ok: true, status: 200, headers: { getSetCookie: () => ['a=b'] }, json: async () => ({ data: { x: 1 } }) }; };
  const api = createApi({ origin: 'https://example.test', fetchImpl, dryRun: false, token: 'secret' });
  const read = await api.get('/p', { cookie: 'c=1' });
  assert.deepEqual(read.setCookie, ['a=b']);
  assert.equal(seen[0].cookie, 'c=1');
  assert.equal(seen[0].authorization, undefined);
  await api.get('/p', { auth: true });
  assert.equal(seen[1].authorization, 'Bearer secret');
  await assert.rejects(createApi({ origin: 'https://example.test', fetchImpl, dryRun: false }).get('/p', { auth: true }), /API_TOKEN_FILE/);
});

test('referral claims: a paid claim must carry a signature and an amount', () => {
  assert.equal(assertNoInventedPayout([]), 0);
  assert.equal(assertNoInventedPayout([{ id: 'a', status: 'claimable', amountLamports: '5' }]), 1);
  assert.throws(() => assertNoInventedPayout([{ id: 'a', status: 'paid', amountLamports: '5' }]), /without a payout signature/);
  assert.throws(() => assertNoInventedPayout([{ id: 'a', status: 'paid', amountLamports: '0', payoutSignature: 's' }]), /no amount/);
});

test('boost payment built by the flow passes the server journal decoder', () => {
  const payer = Keypair.generate(), recipient = Keypair.generate().publicKey.toBase58();
  const quote = { id: 'boost_1_0123456789abcdef', payer: payer.publicKey.toBase58(), recipient, lamports: 12345, memo: boostMemo('boost_1_0123456789abcdef') };
  const { tx, signature } = buildBoostPayment({ quote, payer, blockhash: bs58.encode(new Uint8Array(32).fill(7)) });
  const decoded = decodeBoostPayment(tx.serialize().toString('base64'), quote, signature);
  assert.equal(decoded.signature, signature);
  assert.equal(decoded.quoteId, quote.id);
  assert.throws(() => decodeBoostPayment(tx.serialize().toString('base64'), { ...quote, lamports: 1 }, signature), /does not match the quote/);
});

test('airdrop refusals are client errors only', () => {
  assert(isRefusal(401) && isRefusal(404) && isRefusal(422));
  assert(!isRefusal(200) && !isRefusal(500) && !isRefusal(503));
});

test('holder observer requires full recipient coverage for the target mint', async () => {
  const mint = String(Keypair.generate().publicKey);
  const paid = { mint, kind:'holder', status:'paid', recipientCount:3, paidCount:2, periodStart:1796169600, totalAmount:'80' };
  const activity = { overview:{ receivers:[{ id:'holders', allocatedLamports:'80', confirmedPaidLamports:'80' }] } };
  const ctx = { state:{}, env:{ FUNDED_E2E_MINT:mint, FUNDED_E2E_POLL_TIMEOUT_MS:'0' },
    api:{ get:async path=>({ ok:true, status:200, data:path === '/api/rewards/automatic'
      ? { schedules:[{ ...paid, mint:'other', paidCount:3 },paid] } : activity }) } };
  const observed = await holderRewards.run(ctx);
  await assert.rejects(holderRewards.verify(ctx,observed), error=>error.constructor.name === 'FlowScheduledError');
  paid.paidCount = 3;
  const result = await holderRewards.verify(ctx,observed);
  assert.deepEqual(result.schedule,{ periodStart:1796169600, recipients:3, total:'80' });
});
