import test from 'node:test';
import assert from 'node:assert/strict';
import { Keypair, SystemProgram, Transaction } from '@solana/web3.js';
import { createAdminWithdrawals } from '../server/admin-withdrawals.mjs';
import { createWithdrawalPolicy } from '../server/admin-withdrawal-policy.mjs';
import { ADMIN_EMAIL_AUTHORIZED } from '../server/admin-email-verification.mjs';
import { SOLANA_GENESIS } from '../solana-network.js';

function fixture() {
  const source = Keypair.generate(), admin = Keypair.generate(), other = Keypair.generate();
  const address = String(source.publicKey), destination = String(admin.publicKey);
  let time = Date.parse('2026-12-15T00:00:00Z'), available = false, signerLoads = 0;
  const state = { adminWithdrawalRequests: { reviewed: { id: 'reviewed', source: address,
    amountLamports: '200000000', requestedBy: destination, approvedBy: String(other.publicKey),
    status: 'approved', availableAt: new Date(time - 1000).toISOString(),
    expiresAt: new Date(time + 86400000).toISOString() } } };
  const store = { read: async () => structuredClone(state), update: async fn => structuredClone(await fn(state)) };
  const rpc = { getGenesisHash: async () => SOLANA_GENESIS.devnet,
    getAccountInfo: async () => ({ owner: SystemProgram.programId, data: Buffer.alloc(0), lamports: 1000000000 }),
    getLatestBlockhash: async () => ({ blockhash: Keypair.generate().publicKey.toBase58(), lastValidBlockHeight: 300 }),
    getMinimumBalanceForRentExemption: async () => 890880, getFeeForMessage: async () => ({ value: 10000 }),
    getBlockHeight: async () => 100 };
  const options = { store, env: { FUNDED_ADMIN_WITHDRAW_REVIEW_LAMPORTS: '100000000' }, connection: () => rpc,
    roles: () => [{ address, withdrawable: true, signingMode: 'server' }], now: () => time,
    signerFor: () => { signerLoads++; return available ? source : null; } };
  let handle = createAdminWithdrawals(options);
  async function request(input = {}, wallet = destination, path = 'prepare') {
    let response;
    await handle({ method: 'POST', [ADMIN_EMAIL_AUTHORIZED]: { id: 'fresh-confirmation' } }, {},
      new URL(`http://local/api/admin/withdrawals/${path}`), { session: { wallet }, sessionId: 'original-session',
        body: async () => path === 'prepare'
          ? ({ source: address, destination: wallet, amountLamports: 200000000, requestId: 'reviewed', ...input }) : input,
        json: (_res, status, data) => { response = { status, data }; return true; } });
    return response;
  }
  return { state, request, source, admin, other, rpc, destination, address, options,
    loads: () => signerLoads, enable: () => { available = true; }, advance: ms => { time += ms; },
    restart: () => { handle = createAdminWithdrawals(options); } };
}

test('an interrupted unsigned withdrawal resumes its same reviewed original after the preparation lease expires', async () => {
  const f = fixture();
  assert.equal((await f.request()).status, 503);
  const original = structuredClone(f.state.adminWithdrawalIntents[f.address]);
  assert.equal(f.state.adminWithdrawalRequests.reviewed.status, 'used');
  assert.equal(original.signedTransaction, undefined);
  assert.equal(original.signature, undefined);
  f.advance(60001); f.enable(); f.restart();
  const recovered = await f.request();
  assert.equal(recovered.status, 200, JSON.stringify(recovered.data));
  assert.equal(recovered.data.id, f.state.adminWithdrawalRequests.reviewed.intentId);
  assert.equal(recovered.data.id, original.id);
  assert.equal(recovered.data.status, 'awaiting-admin-signature');
  const wire = Transaction.from(Buffer.from(recovered.data.signedTransaction, 'base64'));
  assert.equal(wire.verifySignatures(false), true);
  assert.equal(wire.signatures.find(row => row.publicKey.equals(f.admin.publicKey)).signature, null);
  const saved = recovered.data.signedTransaction;
  f.advance(60001); f.restart();
  const repeated = await f.request();
  assert.equal(repeated.status, 200);
  assert.equal(repeated.data.signedTransaction, saved);
  assert.equal(repeated.data.id, original.id);
  assert.equal(f.loads(), 2, 'recovery after a saved original must not reopen the source signer');
});

for (const scenario of ['active lease', 'wrong owner', 'changed amount', 'expired review', 'self approval', 'daily cap', 'per-withdrawal cap']) {
  test(`an interrupted withdrawal cannot resume with ${scenario}`, async () => {
    const f = fixture();
    assert.equal((await f.request()).status, 503);
    const original = structuredClone(f.state.adminWithdrawalIntents[f.address]);
    f.enable();
    if (scenario !== 'active lease') f.advance(60001);
    if (scenario === 'expired review') f.advance(86400000);
    if (scenario === 'self approval') f.state.adminWithdrawalRequests.reviewed.approvedBy = f.destination;
    if (scenario === 'daily cap') f.options.env.FUNDED_ADMIN_WITHDRAW_DAILY_LAMPORTS = '100000000';
    if (scenario === 'per-withdrawal cap') f.options.env.FUNDED_ADMIN_WITHDRAW_MAX_LAMPORTS = '100000000';
    const response = await f.request(scenario === 'changed amount' ? { amountLamports: 200000001 } : {},
      scenario === 'wrong owner' ? String(f.other.publicKey) : f.destination);
    assert.ok([403, 409].includes(response.status), JSON.stringify(response));
    assert.deepEqual(f.state.adminWithdrawalIntents[f.address], original);
    assert.equal(f.loads(), 1, 'refusal must occur before reopening the source signer');
  });
}

test('concurrent retries of an interrupted review acquire only one same-original preparation', async () => {
  const f = fixture();
  assert.equal((await f.request()).status, 503);
  const id = f.state.adminWithdrawalRequests.reviewed.intentId;
  f.advance(60001); f.enable();
  const responses = await Promise.all([f.request(), f.request()]);
  assert.deepEqual(responses.map(row => row.status).sort(), [200, 409]);
  assert.equal(f.state.adminWithdrawalIntents[f.address].id, id);
  assert.equal(f.loads(), 2);
});

test('a registered accepted withdrawal recovers its exact finalized original after restart without reopening a signer', async () => {
  const f = fixture(); f.enable();
  const prepared = await f.request();
  assert.equal(prepared.status, 200);
  const original = prepared.data;
  const transaction = Transaction.from(Buffer.from(original.signedTransaction, 'base64'));
  transaction.partialSign(f.admin);
  const registered = await f.request({ intentId: original.id, signedTransaction: transaction.serialize().toString('base64') }, f.destination, 'submit');
  assert.equal(registered.status, 200);
  const signature = registered.data.signature;
  f.rpc.getParsedTransaction = async observed => {
    assert.equal(observed, signature);
    return { slot: 123, transaction: { signatures: [signature, 'source-signature'], message: {
      recentBlockhash: original.blockhash,
      accountKeys: [{ pubkey: f.admin.publicKey, signer: true }, { pubkey: f.source.publicKey, signer: true }],
      instructions: [{ program: 'system', parsed: { type: 'transfer', info: {
        source: f.address, destination: f.destination, lamports: 200000000 } } }] } },
    meta: { err: null, fee: 10000, preBalances: [1000000000, 1000000000], postBalances: [1199990000, 800000000], innerInstructions: [] } };
  };
  f.restart();
  const recovered = await f.request();
  assert.equal(recovered.status, 200);
  assert.equal(recovered.data.signature, signature);
  assert.equal(recovered.data.amountLamports, '200000000');
  assert.equal(recovered.data.sourceDebitLamports, '200000000');
  assert.equal(recovered.data.recipientCreditLamports, '199990000');
  assert.equal(recovered.data.finalized, true);
  assert.equal(f.state.adminWithdrawalIntents[f.address].id, original.id);
  assert.equal(f.state.adminWithdrawalIntents[f.address].status, 'finalized');
  assert.equal(Object.values(f.state.adminAudit).filter(row => row.action === 'wallet-withdrawal').length, 1);
  assert.equal(f.loads(), 1);
});

test('a withdrawal refuses a recipient different from the signed-in admin before opening a signer', async () => {
  const f = fixture(); f.enable();
  const response = await f.request({ destination: String(f.other.publicKey) });
  assert.equal(response.status, 403);
  assert.equal(f.loads(), 0);
  assert.equal(f.state.adminWithdrawalRequests.reviewed.status, 'approved');
});

test('a changed signed withdrawal cannot replace its saved message or signature', async () => {
  const f = fixture(); f.enable();
  const prepared = await f.request();
  assert.equal(prepared.status, 200);
  const before = structuredClone(f.state.adminWithdrawalIntents[f.address]);
  const tampered = Transaction.from(Buffer.from(prepared.data.signedTransaction, 'base64'));
  tampered.instructions[0].data.writeBigUInt64LE(200000001n, 4);
  tampered.partialSign(f.source, f.admin);
  const refused = await f.request({ intentId: prepared.data.id, signedTransaction: tampered.serialize().toString('base64') }, f.destination, 'submit');
  assert.equal(refused.status, 403);
  assert.deepEqual(f.state.adminWithdrawalIntents[f.address], before);
  assert.equal(f.loads(), 1);
});

test('a reviewed withdrawal requires a different admin approval and its original delay before any source signing', async () => {
  const f = fixture(); f.enable();
  const review = f.state.adminWithdrawalRequests.reviewed;
  review.status = 'pending'; delete review.approvedBy;
  review.availableAt = '2026-12-15T00:01:00.000Z';
  assert.equal((await f.request({ requestId: 'reviewed' }, f.destination, 'approve')).status, 403);
  assert.equal(review.status, 'pending');
  const approved = await f.request({ requestId: 'reviewed' }, String(f.other.publicKey), 'approve');
  assert.equal(approved.status, 200);
  assert.equal(approved.data.approvedBy, String(f.other.publicKey));
  assert.equal(approved.data.usable, false);
  assert.equal((await f.request()).status, 409);
  assert.equal(f.loads(), 0);
  assert.equal(review.status, 'approved');
  f.advance(60000);
  assert.equal((await f.request()).status, 200);
  assert.equal(f.loads(), 1);
});

test('a remote source signing failure remains refused after lease expiry and restart without a second signing attempt', async () => {
  const f = fixture(); let calls = 0;
  f.options.signerFor = () => ({ publicKey: f.source.publicKey,
    remoteSign: async () => { calls++; throw Error('Source signing response lost after invocation.'); } });
  f.restart();
  assert.equal((await f.request()).status, 503);
  const original = structuredClone(f.state.adminWithdrawalIntents[f.address]);
  f.advance(60001); f.restart();
  const retry = await f.request();
  assert.equal(retry.status, 409);
  assert.equal(calls, 1);
  assert.deepEqual(f.state.adminWithdrawalIntents[f.address], original);
});

test('a late same-original source signature is preserved after lease expiry while restart refuses another signer invocation', async () => {
  const f = fixture(), blockhash = String(Keypair.generate().publicKey);
  f.rpc.getLatestBlockhash = async () => ({ blockhash, lastValidBlockHeight: 300 });
  const transaction = new Transaction({ feePayer: f.admin.publicKey, recentBlockhash: blockhash })
    .add(SystemProgram.transfer({ fromPubkey: f.source.publicKey, toPubkey: f.admin.publicKey, lamports: 200000000 }));
  transaction.partialSign(f.source);
  const sourceSignature = transaction.signatures.find(row => row.publicKey.equals(f.source.publicKey)).signature;
  let started, release, calls = 0;
  const invocation = new Promise(resolve => { started = resolve; });
  const response = new Promise(resolve => { release = () => resolve(sourceSignature); });
  f.options.signerFor = () => ({ publicKey: f.source.publicKey, remoteSign: async message => {
    calls++; assert.ok(Buffer.from(message).equals(transaction.serializeMessage())); started(); return response;
  } });
  f.restart();
  const pending = f.request();
  await invocation;
  const id = f.state.adminWithdrawalIntents[f.address].id;
  try {
    assert.equal(f.state.adminWithdrawalIntents[f.address].sourceSigningStarted, true);
    f.advance(60001); f.restart();
    assert.equal((await f.request()).status, 409);
    assert.equal(calls, 1);
  } finally { release(); }
  const completed = await pending;
  assert.equal(completed.status, 200);
  assert.equal(completed.data.id, id);
  assert.equal(completed.data.sourceSigningStarted, true);
  assert.equal(completed.data.signedTransaction, transaction.serialize({ requireAllSignatures: false }).toString('base64'));
  f.restart();
  const recovered = await f.request();
  assert.equal(recovered.status, 200);
  assert.equal(recovered.data.signedTransaction, completed.data.signedTransaction);
  assert.equal(calls, 1);
});

test('an older preparation without proven pre-sign state cannot reuse a consumed review', async () => {
  const f = fixture();
  assert.equal((await f.request()).status, 503);
  delete f.state.adminWithdrawalIntents[f.address].sourceSigningStarted;
  f.advance(60001); f.enable(); f.restart();
  assert.equal((await f.request()).status, 409);
  assert.equal(f.loads(), 1);
});

test('an unresolved source signing keeps its amount reserved against the daily cap after lease expiry', async () => {
  const f = fixture();
  f.options.env.FUNDED_ADMIN_WITHDRAW_DAILY_LAMPORTS = '300000000';
  f.options.signerFor = () => ({ publicKey: f.source.publicKey,
    remoteSign: async () => { throw Error('Source signing result unavailable.'); } });
  f.restart();
  assert.equal((await f.request()).status, 503);
  f.advance(60001);
  const policy = createWithdrawalPolicy(f.options);
  assert.throws(() => policy.check(f.state, 200000000), error => error.status === 409 && /24-hour/.test(error.message));
});

test('an unmarked legacy withdrawal below the review threshold refuses replacement after lease expiry', async () => {
  const f = fixture();
  f.options.env.FUNDED_ADMIN_WITHDRAW_REVIEW_LAMPORTS = '1000000000';
  assert.equal((await f.request()).status, 503);
  delete f.state.adminWithdrawalIntents[f.address].sourceSigningStarted;
  const original = structuredClone(f.state.adminWithdrawalIntents[f.address]);
  f.advance(60001); f.enable(); f.restart();
  assert.equal((await f.request()).status, 409);
  assert.equal(f.loads(), 1);
  assert.deepEqual(f.state.adminWithdrawalIntents[f.address], original);
});

test('an unmarked legacy preparation retains its daily-cap liability after lease expiry', async () => {
  const f = fixture();
  f.options.env.FUNDED_ADMIN_WITHDRAW_REVIEW_LAMPORTS = '1000000000';
  f.options.env.FUNDED_ADMIN_WITHDRAW_DAILY_LAMPORTS = '300000000';
  assert.equal((await f.request()).status, 503);
  delete f.state.adminWithdrawalIntents[f.address].sourceSigningStarted;
  f.advance(60001);
  const policy = createWithdrawalPolicy(f.options);
  assert.throws(() => policy.check(f.state, 200000000), error => error.status === 409 && /24-hour/.test(error.message));
});
