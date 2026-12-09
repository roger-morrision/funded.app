import test from 'node:test';
import assert from 'node:assert/strict';
import { Keypair, PublicKey, SystemProgram, Transaction } from '@solana/web3.js';
import { prepareWalletPaidClaim, verifyWalletPaidClaim, walletClaimExpiry, walletFeeShortfall, walletClaimRequest } from '../server/wallet-paid-claim.mjs';
import { walletPaying, walletClaimSigner, createClaimTogether, needsWalletSignature } from '../src/features/shared/wallet-claim.js';
import { claimAllGroups } from '../src/features/shared/claim-all-loop.js';

const wallet = Keypair.generate(), authority = Keypair.generate(), vault = Keypair.generate().publicKey;
const blockhash = () => Keypair.generate().publicKey.toBase58();
// A payout the authority signs, with the claiming wallet as fee payer.
const instructions = () => [SystemProgram.transfer({ fromPubkey: authority.publicKey, toPubkey: wallet.publicKey, lamports: 1234 }),
  SystemProgram.transfer({ fromPubkey: wallet.publicKey, toPubkey: vault, lamports: 0 })];
const encode = transaction => transaction.serialize({ requireAllSignatures: false, verifySignatures: false }).toString('base64');

// The browser side: a wallet that signs whatever it is given, like a real extension.
const browser = ({ freshBlockhash = blockhash(), signer = wallet, calls = [] } = {}) => {
  const provider = { signAllTransactions: async list => { calls.push(list.length); list.forEach(tx => tx.partialSign(signer)); return list; },
    signTransaction: async tx => { calls.push(1); tx.partialSign(signer); return tx; } };
  const appState = { getSolana: async () => ({ Transaction }), base64ToBytes: value => Buffer.from(value, 'base64'),
    bytesToBase64: bytes => Buffer.from(bytes).toString('base64'), assertWalletSessionCurrent: () => {},
    getTradePreviewConnection: async () => ({ getLatestBlockhash: async () => ({ blockhash: freshBlockhash }) }) };
  return { appState, session: { address: wallet.publicKey.toBase58(), provider }, calls, freshBlockhash };
};

test('a claim the wallet signed with a fresh blockhash is accepted and gets only the wallet signature', async () => {
  const prepared = prepareWalletPaidClaim({ instructions: instructions(), wallet: wallet.publicKey, blockhash: blockhash() });
  const { appState, session, freshBlockhash } = browser();
  const [signed] = await walletClaimSigner(appState, session)([{ status: 'awaiting-wallet-signature', transaction: prepared }]);
  const transaction = verifyWalletPaidClaim({ signedTransaction: signed.walletSignedTransaction, instructions: instructions(),
    wallet: wallet.publicKey, authority: authority.publicKey });
  assert.equal(transaction.recentBlockhash, freshBlockhash);
  assert.equal(transaction.feePayer.toBase58(), wallet.publicKey.toBase58());
  transaction.partialSign(authority);
  assert.equal(transaction.verifySignatures(), true, 'the authority signature completes the transaction');
});

test('a changed, unsigned or authority-signed claim is refused', () => {
  const base = { instructions: instructions(), wallet: wallet.publicKey, authority: authority.publicKey };
  const sign = (items, ...signers) => { const tx = new Transaction({ feePayer: wallet.publicKey, recentBlockhash: blockhash() }).add(...items); tx.partialSign(...signers); return encode(tx); };
  const changed = [SystemProgram.transfer({ fromPubkey: authority.publicKey, toPubkey: wallet.publicKey, lamports: 9999 }), instructions()[1]];
  assert.throws(() => verifyWalletPaidClaim({ ...base, signedTransaction: sign(changed, wallet) }), error => error.code === 'WALLET_CLAIM_CHANGED' && error.status === 409);
  const unsigned = new Transaction({ feePayer: wallet.publicKey, recentBlockhash: blockhash() }).add(...instructions());
  assert.throws(() => verifyWalletPaidClaim({ ...base, signedTransaction: encode(unsigned) }), error => error.status === 403);
  assert.throws(() => verifyWalletPaidClaim({ ...base, signedTransaction: sign(instructions(), wallet, authority) }), error => error.status === 400);
  assert.throws(() => verifyWalletPaidClaim({ ...base, signedTransaction: 'not base64!' }), error => error.status === 400);
  const otherPayer = new Transaction({ feePayer: authority.publicKey, recentBlockhash: blockhash() }).add(...instructions());
  otherPayer.partialSign(wallet, authority);
  assert.throws(() => verifyWalletPaidClaim({ ...base, signedTransaction: encode(otherPayer) }), error => error.code === 'WALLET_CLAIM_CHANGED');
});

test('the wallet must keep its rent-exempt minimum after the fees and any token account it opens', async () => {
  const connection = balance => ({ getBalance: async () => balance, getMinimumBalanceForRentExemption: async () => 890_880,
    getLatestBlockhash: async () => ({ blockhash: blockhash(), lastValidBlockHeight: 99 }) });
  assert.equal(await walletFeeShortfall({ connection: connection(900_880), wallet: wallet.publicKey }), 0n);
  assert.equal(await walletFeeShortfall({ connection: connection(900_000), wallet: wallet.publicKey }), 880n);
  assert.equal(await walletFeeShortfall({ connection: connection(900_880), wallet: wallet.publicKey, signatures: 4, extraLamports: 100n }), 10_100n);
  const claimRead = balance => read => read({ connection: connection(balance) });
  const [status, body] = await walletClaimRequest({ claimRead: claimRead(1), wallet: wallet.publicKey, instructions: instructions(), details: {} });
  assert.equal(status, 409);
  assert.equal(body.code, 'WALLET_FEE_FUNDS_REQUIRED');
  const [ok, prepared] = await walletClaimRequest({ claimRead: claimRead(5_000_000), wallet: wallet.publicKey, batches: [instructions(), instructions()], details: { mint: 'm' } });
  assert.equal(ok, 202);
  assert.equal(prepared.mint, 'm');
  assert.equal(prepared.transactions.length, 2);
  assert.equal(needsWalletSignature(prepared), true);
});

test('an expired wallet approval has no journal expiry', async () => {
  const connection = valid => ({ isBlockhashValid: async () => ({ value: valid }), getBlockHeight: async () => 1000 });
  assert.equal(await walletClaimExpiry(connection(true), blockhash()), 1151);
  assert.equal(await walletClaimExpiry(connection(false), blockhash()), null);
});

test('a wallet-paying request signs the prepared claim and repeats the same request once', async () => {
  const requests = [];
  const request = async (path, options) => { requests.push([path, options]);
    return { data: options.body?.walletSignedTransaction ? { status: 'paid' } : { status: 'awaiting-wallet-signature', transaction: 'AAAA' } }; };
  const result = await walletPaying(request, async data => ({ walletSignedTransaction: `signed:${data.transaction}` }))('/claim', { method: 'POST', body: { a: 1 } });
  assert.deepEqual(result.data, { status: 'paid' });
  const {signal,...submittedOptions}=requests[1][1];
  assert.deepEqual([requests[1][0],submittedOptions], ['/claim', { method: 'POST', body: { a: 1, walletSignedTransaction: 'signed:AAAA' } }]);
  assert.equal(signal.aborted,false);
  const plain = await walletPaying(async () => ({ data: { status: 'verifying' } }), () => assert.fail('no signature needed'))('/x');
  assert.equal(plain.data.status, 'verifying');
});

test('Claim all asks the wallet once for every coin, across SOL and pair-token lists', async () => {
  const { appState, session, calls } = browser();
  const together = createClaimTogether(walletClaimSigner(appState, session), 2);
  const sent = [];
  const prepare = () => prepareWalletPaidClaim({ instructions: instructions(), wallet: wallet.publicKey, blockhash: blockhash() });
  const request = async (path, options = {}) => {
    if (path === '/none') return { data: { status: 'nothing' } };
    if (options.body?.walletSignedTransaction || options.body?.walletSignedTransactions) { sent.push([path, options.body]); return { data: { status: 'paid' } }; }
    return { data: path === '/b' ? { status: 'awaiting-wallet-signature', transactions: [prepare(), prepare()] }
      : { status: 'awaiting-wallet-signature', transaction: prepare() } };
  };
  const claimGroup = async (group, wrap) => ((await wrap(request)(group.key, { method: 'POST' })).data.status === 'paid' ? 'paid' : 'pending');
  const [sol, tokens] = await Promise.all([
    claimAllGroups({ together, load: async () => [{ key: '/a', mint: 'a', amountLamports: 5n }, { key: '/none', mint: 'n' }], claimGroup }),
    claimAllGroups({ together, load: async () => { await new Promise(resolve => setTimeout(resolve, 5)); return [{ key: '/b', mint: 'b' }]; }, claimGroup })]);
  assert.deepEqual(calls, [3], 'one wallet approval covered all three transactions');
  assert.equal(sol.paidLamports, 5n);
  assert.equal(sol.pending, 1);
  assert.equal(tokens.paidCoins, 1);
  assert.equal(sent.length, 2);
  for (const [path, body] of sent) for (const signed of body.walletSignedTransactions || [body.walletSignedTransaction])
    assert.ok(verifyWalletPaidClaim({ signedTransaction: signed, instructions: instructions(), wallet: wallet.publicKey, authority: authority.publicKey }), path);
});

test('a declined approval fails every coin of that Claim all without sending anything', async () => {
  const together = createClaimTogether(async () => { throw new Error('User rejected the request.'); }, 1);
  let sends = 0;
  const request = async (path, options = {}) => { if (options.body?.walletSignedTransaction) sends++; return { data: { status: 'awaiting-wallet-signature', transaction: 'AAAA' } }; };
  const result = await claimAllGroups({ together, load: async () => [{ key: '/a', mint: 'a' }, { key: '/b', mint: 'b' }],
    claimGroup: async (group, wrap) => { await wrap(request)(group.key, {}); return 'paid'; } });
  assert.equal(result.failures.length, 2);
  assert.equal(result.failures[0].error, 'User rejected the request.');
  assert.equal(sends, 0);
  const empty = createClaimTogether(() => assert.fail('nothing to approve'), 1);
  assert.equal((await claimAllGroups({ together: empty, load: async () => [], claimGroup: async () => 'paid' })).paidCoins, 0);
});

test('a wallet that can sign only one at a time is asked once per transaction', async () => {
  const { appState, session, calls } = browser();
  delete session.provider.signAllTransactions;
  const prepared = [1, 2].map(() => ({ transaction: prepareWalletPaidClaim({ instructions: instructions(), wallet: wallet.publicKey, blockhash: blockhash() }) }));
  const signed = await walletClaimSigner(appState, session)(prepared);
  assert.deepEqual(calls, [1, 1]);
  assert.equal(signed.length, 2);
  await assert.rejects(walletClaimSigner(appState, { ...session, provider: {} })(prepared), /cannot approve claims/);
  assert.ok(new PublicKey(session.address));
});
