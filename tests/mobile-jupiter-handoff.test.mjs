import test from 'node:test';
import assert from 'node:assert/strict';
import bs58 from 'bs58';
import { Keypair, VersionedTransaction, SystemProgram } from '@solana/web3.js';
import { NATIVE_MINT } from '@solana/spl-token';
import { buildJupiterTrade, submitJupiterTrade, JUPITER_PROGRAM_ID } from '../jupiter-trading.js';
import { verifyPhantomMobileTransaction } from '../phantom-mobile-crypto.js';
import { createMobileWalletRelay } from '../server/mobile-wallet-relay.mjs';

const key = () => String(Keypair.generate().publicKey);
const encode = tx => Buffer.from(tx.serialize()).toString('base64');
const decode = request => VersionedTransaction.deserialize(Buffer.from(request.transaction, 'base64'));

// Synthetic route and RPC replies. Exchange real v0 messages and signatures
// through the relay, including one writable address from a lookup table.
async function fixture(side = 'buy', options = {}) {
  const wallet = Keypair.generate(), mint = key(), feeOwner = key(), account = key(), fresh = key();
  const user = wallet.publicKey, buy = side === 'buy', amount = buy ? '0.1' : '1.500001';
  const inAmount = buy ? '100000000' : '1500001';
  const data = { side, mint, user: String(user), amount: inAmount, decimals: 6, slippageBps: 100,
    quote: { inAmount, outAmount: buy ? '1234567' : '100000009', otherAmountThreshold: buy ? '1222222' : '99000001' },
    instructions: { computeBudgetInstructions: [], setupInstructions: [], otherInstructions: [], swapInstruction: {
      programId: JUPITER_PROGRAM_ID, data: 'AQID', accounts: [{ pubkey: String(user), isSigner: true }, { pubkey: account, isWritable: true }] } },
    lookupTables: [{ key: key(), addresses: [account] }], blockhash: key(), lastValidBlockHeight: 100 };
  const input = { side, mint, user, amount, feeOwner, tokenSymbol: 'TEST', tokenName: 'Test Token' };
  const trade = await buildJupiterTrade({ ...input, request: async () => ({ available: true, data }) });
  const origin = 'https://funded.vip', id = 'a'.repeat(48), pollToken = 'b'.repeat(64);
  const relay = createMobileWalletRelay({ appOrigin: origin, getLatestBlockhash: options.refresh || (async () => ({ blockhash: fresh, lastValidBlockHeight: 999 })) });
  async function call(path, body, method = 'POST') {
    let status, result;
    await relay.handle({ method, headers: { origin, 'x-mobile-wallet-token': pollToken } },
      { writeHead(code) { status = code; }, end(text) { result = JSON.parse(text); } },
      new URL('/api/mobile-wallet/' + path + (path === 'relay' && method === 'POST' ? '' : '/' + id), origin), async () => body);
    if (status !== 200 && status !== 201) throw Error('Relay ' + status + ' ' + result.error);
    return result;
  }
  const prepared = [], sent = [], reports = [], requests = [];
  let returned;
  const provider = { remoteMobile: true, publicKey: user, signAndSendTransaction: () => assert.fail('remote signer must never broadcast'),
    async signTransaction(tx) {
      const request = { publicKey: String(user), summary: tx.fundedTradeSummary, transaction: encode(tx), lastValidBlockHeight: tx.fundedLastValidBlockHeight };
      requests.push(request);
      options.beforeRegister?.(request, wallet);
      await call('relay', { id, pollToken, transactionRequest: request });
      const refreshed = await call('trade-refresh', {});
      const signed = decode(refreshed);
      assert.equal(refreshed.lastValidBlockHeight, 999);
      assert.equal(signed.message.recentBlockhash, fresh);
      assert.equal(signed.message.addressTableLookups.length, 1);
      const expected = decode(request);
      expected.message.recentBlockhash = fresh;
      assert.equal(encode(signed), encode(expected));
      options.change?.(signed, wallet);
      signed.sign([wallet]);
      await call('trade', { transaction: encode(signed) });
      const { result } = await call('relay', null, 'GET');
      returned = verifyPhantomMobileTransaction(tx, result.transaction, String(user), result.blockhash);
      returned.fundedLastValidBlockHeight = result.lastValidBlockHeight;
      options.afterRelay?.(returned, wallet);
      return returned;
    },
    reportTradeSubmission: async signature => reports.push(signature) };
  const connection = { getBlockHeight: async () => options.height ?? 500,
    isBlockhashValid: async hash => ({ value: hash === fresh && !options.invalidHash }),
    sendRawTransaction: async wire => {
      const tx = VersionedTransaction.deserialize(wire);
      sent.push(tx);
      assert.equal(tx.message.recentBlockhash, fresh);
      assert.equal(prepared[0].signature, bs58.encode(tx.signatures[0]));
      if (options.uncertain) throw Error('RPC lost after accepted send');
      return prepared[0].signature;
    }, getSignatureStatuses: async () => ({ value: [{ confirmationStatus: 'finalized', err: null, slot: 9 }] }) };
  return { requests, sent, reports, prepared, trade, fresh, call, run: overrides => submitJupiterTrade({ ...input, provider, connection,
    preparedTrade: trade, onPrepared: async row => { prepared.push(row); await options.prepare?.(returned); }, ...overrides }) };
}

for (const side of ['buy', 'sell']) test('Jupiter mobile ' + side + ' reviews exact SOL terms and sends the refreshed original once', async () => {
  const f = await fixture(side, { prepare: tx => { tx.signatures[0].fill(0); } });
  const result = await f.run();
  assert.equal(f.sent.length, 1);
  assert.deepEqual(f.prepared, [{ signature: result.signature, blockhash: f.fresh, lastValidBlockHeight: 999 }]);
  assert.deepEqual(f.reports, [result.signature]);
  assert.equal(result.lastValidBlockHeight, 999);
  const { summary, lastValidBlockHeight } = f.requests[0];
  assert.equal(lastValidBlockHeight, 100);
  assert.equal(summary.mint, String(f.trade.mint));
  assert.equal(summary.tokenSymbol, 'TEST');
  assert.equal(summary.side, side);
  assert.equal(summary.quoteMint, String(NATIVE_MINT));
  if (side === 'buy') {
    assert.equal(summary.spendSol, '0.100000000');
    assert.equal(summary.maximumSpendSol, summary.spendSol);
    assert.equal(summary.appFeeSol, '0.001000000');
    assert.equal(summary.targetTotalSol, '0.101000000');
    assert.equal(summary.maximumTotalSol, summary.targetTotalSol);
    assert.equal(summary.tokenAmount, '1.234567');
    assert.equal(summary.minimumTokenAmount, '1.222222');
  } else {
    assert.equal(summary.tokenAmount, '1.500001');
    assert.equal(summary.appFeeSol, '0.000990000');
    assert.equal(summary.expectedSol, '0.099010009');
    assert.equal(summary.minimumSol, '0.098010001');
  }
});

for (const [name, change] of Object.entries({
  program: tx => { tx.message.staticAccountKeys[tx.message.compiledInstructions[0].programIdIndex] = SystemProgram.programId; },
  instruction: tx => { tx.message.compiledInstructions[0].data[0]++; },
  fee: tx => { tx.message.compiledInstructions.at(-1).data[4]++; },
  lookup: tx => { tx.message.addressTableLookups[0].accountKey = Keypair.generate().publicKey; },
})) test('Jupiter mobile relay rejects a changed ' + name, async () => {
  const f = await fixture('buy', { change });
  await assert.rejects(f.run(), /Relay 4\d\d/);
  assert.equal(f.prepared.length + f.sent.length, 0);
});

test('Jupiter mobile refuses stale or changed review terms before opening the phone', async () => {
  for (const edit of [t => { t.quoteMint = key(); }, t => { t.jupiter.builtAt -= 30000; },
    t => { t.jupiter.instructions.at(-1).data[4]++; }, t => { t.minimumOutputAmount++; }]) {
    const f = await fixture();
    edit(f.trade);
    await assert.rejects(f.run(), /SOL|review|expired/i);
    assert.equal(f.requests.length, 0);
  }
  for (const overrides of [{ user: key() }, { mint: key() }, { amount: '1' }, { feeOwner: key() }, { side: 'sell' }]) {
    const f = await fixture();
    await assert.rejects(f.run(overrides), /review|wallet/i);
    assert.equal(f.requests.length, 0);
  }
});

test('Jupiter mobile rechecks expiry, blockhash, signature and exact message after approval', async () => {
  for (const options of [{ height: 990 }, { invalidHash: true }, { afterRelay: tx => { delete tx.fundedLastValidBlockHeight; } },
    { afterRelay: tx => { tx.signatures[0].fill(1); } },
    { afterRelay: (tx, wallet) => { tx.message.compiledInstructions.at(-1).data[4]++; tx.sign([wallet]); } }]) {
    const f = await fixture('buy', options);
    await assert.rejects(f.run(), /expiry|expired|signature|different|changed|blockhash/i);
    assert.equal(f.requests.length, 1);
    assert.equal(f.prepared.length + f.sent.length, 0);
  }
});

test('Jupiter mobile requires recovery storage and the same wallet before sending', async () => {
  const f = await fixture('buy', { prepare: async () => { throw Error('Storage unavailable'); } });
  await assert.rejects(f.run(), /Storage unavailable/);
  assert.equal(f.sent.length, 0);
  const g = await fixture();
  await assert.rejects(g.run({ assertWalletCurrent: () => { if (g.prepared.length) throw Error('Session changed'); } }), /Session changed/);
  assert.equal(g.sent.length, 0);
});

test('Jupiter mobile retains the exact refreshed original if the send acknowledgement is lost', async () => {
  const f = await fixture('buy', { uncertain: true });
  await assert.rejects(f.run(), e => /RPC lost/.test(e.message) && e.signature === f.prepared[0].signature
    && e.lastValidBlockHeight === 999 && e.blockhash === f.fresh);
  assert.equal(f.sent.length, 1);
  assert.equal(f.requests.length, 1);
  assert.equal(f.reports.length, 0);
});

test('Jupiter refresh refuses a payer-signed request, unreviewed v0, wrong payer or other program', async () => {
  for (const beforeRegister of [(r, w) => { const tx = decode(r); tx.sign([w]); r.transaction = encode(tx); },
    r => { delete r.summary; }, r => { r.publicKey = key(); }, r => { const tx = decode(r);
      tx.message.staticAccountKeys[tx.message.compiledInstructions[0].programIdIndex] = SystemProgram.programId; r.transaction = encode(tx); }]) {
    const f = await fixture('buy', { beforeRegister });
    await assert.rejects(f.run(), /Relay (400|503)/);
    assert.equal(f.sent.length, 0);
  }
});

test('Jupiter refresh excludes a missing second signer, non-SOL review and unrelated or unresolved program alongside Jupiter', async () => {
  for (const beforeRegister of [
    r => { const tx = decode(r); tx.message.header.numRequiredSignatures++; tx.signatures.push(new Uint8Array(64)); r.transaction = encode(tx); },
    r => { r.summary.quoteMint = key(); },
    r => { const tx = decode(r); tx.message.compiledInstructions.at(-1).programIdIndex = 1; r.transaction = encode(tx); },
    r => { const tx = decode(r); tx.message.compiledInstructions.at(-1).programIdIndex = tx.message.staticAccountKeys.length; r.transaction = encode(tx); }
  ]) {
    const f = await fixture('buy', { beforeRegister });
    await assert.rejects(f.run(), /Relay (400|503)/);
    assert.equal(f.sent.length, 0);
  }
});

test('a late Jupiter refresh cannot replace a newer phone review', async () => {
  let started, release, reads = 0;
  const pending = new Promise(resolve => { started = resolve; });
  const first = new Promise(resolve => { release = resolve; });
  const newest = { blockhash: key(), lastValidBlockHeight: 777 };
  const f = await fixture('buy', { refresh: async () => { if (reads++) return newest; started(); return first; } });
  const stale = f.run();
  await pending;
  const current = await f.call('trade-refresh', {});
  release({ blockhash: key(), lastValidBlockHeight: 600 });
  await assert.rejects(stale, /Relay 503/);
  assert.equal(current.lastValidBlockHeight, newest.lastValidBlockHeight);
  assert.equal(decode(current).message.recentBlockhash, newest.blockhash);
  assert.deepEqual(await f.call('trade-request', null, 'GET'), current);
  assert.equal(f.sent.length, 0);
});
