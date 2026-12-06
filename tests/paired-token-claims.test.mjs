import test from 'node:test';
import assert from 'node:assert/strict';
import { Keypair, PublicKey, SystemProgram, Transaction } from '@solana/web3.js';
import { pairedShares, pairedAutomationRecipients, pairedLaunches, automationRecipients, PAIRED_X_CLAIMS } from '../server/paired-token-claims.mjs';
import { claimPairedXReward } from '../server/paired-token-x-claim.mjs';
import { createPairedTokenClaimRoutes, pairedClaimPath } from '../server/routes/paired-token-claims.mjs';
import { publicWalletSignedV3Post } from '../server/v3-public-post-paths.mjs';
import { prepareWalletPaidClaim, verifyWalletPaidClaim } from '../server/wallet-paid-claim.mjs';

const key = () => Keypair.generate().publicKey.toBase58();
const creatorKey = Keypair.generate(), referrerKey = Keypair.generate();
const programId = key(), mint = key(), creator = creatorKey.publicKey.toBase58(), referrer = referrerKey.publicKey.toBase58(), ops = key(), quoteMint = key();
const blockhash = key();
// The claiming wallet signs the prepared transaction, as a browser wallet would.
const walletSign = (encoded, signer) => {
  const transaction = Transaction.from(Buffer.from(encoded, 'base64')); transaction.partialSign(signer);
  return transaction.serialize({ requireAllSignatures: false, verifySignatures: false }).toString('base64');
};
// Stand-in claim instructions: the wallet pays the fee; the amount is visible in the transfer.
const buildClaim = async ({ share, wallet }) => ({ amount: share.claimable, level: share.level, destination: new PublicKey(wallet),
  owner: new PublicKey(ops), instructions: [SystemProgram.transfer({ fromPubkey: new PublicKey(wallet), toPubkey: new PublicKey(quoteMint), lamports: Number(share.claimable) })] });
const launch = { mint, creatorWallet: creator, xUserId: '42', onchainVerified: true, cluster: 'devnet',
  pumpFeeRoute: { scope: 'per-mint-v3', programId } };
const budget = { units: [100n, 0n, 50n], released: [30n, 0n, 10n], owed: [70n, 0n, 40n], available: 60n,
  ledger: { paid: [0n, 0n, 25n, 8n, 0n], withdrawn: [0n, 0n, 5n, 0n, 0n] } };
const coin = { budget, recipients: [ops, referrer, PublicKey.default.toBase58(), PublicKey.default.toBase58()], decimals: 6, symbol: 'USDC' };

test('pair-token shares: creator and X capped by the coin balance, referral per level from the automation record', () => {
  assert.deepEqual(pairedShares({ coin, launch, wallet: creator, xUserId: null }), [{ kind: 'creator', claimed: 30n, claimable: 60n, earned: 100n }]);
  assert.deepEqual(pairedShares({ coin, launch, wallet: key(), xUserId: '42' }), [{ kind: 'x', claimed: 10n, claimable: 40n, earned: 50n }]);
  assert.deepEqual(pairedShares({ coin, launch, wallet: referrer, xUserId: null }), [{ kind: 'referral', level: 1, claimed: 5n, claimable: 20n, earned: 25n }]);
  assert.deepEqual(pairedShares({ coin, launch, wallet: key(), xUserId: '7' }), []);
});

test('pair-token automation recipients use the frozen settlement upline and pad missing levels', () => {
  assert.throws(() => pairedAutomationRecipients(launch, {}, {}), /operations recipient/);
  const state = { v3Settlements: {
    b: { mint, status: 'finalized', slot: 9, referralUpline: [key()] },
    a: { mint, status: 'finalized', slot: 3, referralUpline: [referrer] } } };
  const recipients = pairedAutomationRecipients(launch, state, { FUNDED_V3_OPERATIONS_RECIPIENT: ops });
  assert.deepEqual(recipients, [ops, referrer, PublicKey.default.toBase58(), PublicKey.default.toBase58()]);
  const data = Buffer.alloc(233); recipients.forEach((value, index) => new PublicKey(value).toBuffer().copy(data, 104 + index * 32));
  assert.deepEqual(automationRecipients({ owner: new PublicKey(programId), data }, programId), recipients);
  assert.equal(automationRecipients({ owner: new PublicKey(key()), data }, programId), null);
  assert.deepEqual(pairedLaunches({ launches: { [mint]: launch, other: { ...launch, mint: key(), cluster: 'mainnet' } } }, programId).map(row => row.mint), [mint]);
});

const memoryStore = state => ({ read: async () => structuredClone(state),
  update: async mutator => { const draft = structuredClone(state); const result = await mutator(draft); state = draft; return result; },
  get state() { return state; } });

test('a funded pair-token X claim is finished by the scheduler without sending a new funding transaction', async () => {
  const store = memoryStore({ [PAIRED_X_CLAIMS]: { sig1: { signature: 'sig1', mint, wallet: creator, amount: '40', status: 'funded', fundedAt: 5 } } });
  const calls = [];
  const scheduler = { recordDirectFunded: async input => { calls.push(input); return { id: input.id }; }, execute: async () => {} };
  const rewardStore = { read: async () => ({ schedules: { 'paired:sig1': { payments: { [creator]: { status: 'paid', finalized: true, balanceDeltaVerified: true, signature: 'pay1' } } } } }) };
  const connection = { sendRawTransaction: () => assert.fail('nothing new is broadcast') };
  const result = await claimPairedXReward({ connection, keeper: Keypair.generate(), mint, quoteMint, wallet: creator,
    xUserId: '42', store, scheduler, rewardStore });
  assert.deepEqual(result, { status: 'paid', signature: 'pay1', amount: '40', wallet: creator });
  assert.equal(calls[0].asset, quoteMint);
  assert.equal(calls[0].recipient, creator);
  assert.equal(store.state[PAIRED_X_CLAIMS].sig1.status, 'paid');
});

test('a signed pair-token X claim is confirmed first; a failed one is closed and a new wallet approval is asked for', async () => {
  const store = memoryStore({ [PAIRED_X_CLAIMS]: { sig2: { signature: 'sig2', mint, wallet: creator, amount: '40', status: 'signed' } } });
  const connection = { getSignatureStatuses: async () => ({ value: [{ err: { InstructionError: [] } }] }) };
  const closed = await claimPairedXReward({ connection, keeper: Keypair.generate(), mint, quoteMint, wallet: creator,
    xUserId: '42', store, scheduler: {}, rewardStore: {} });
  assert.deepEqual(closed, { status: 'needs-wallet-signature' });
  assert.equal(store.state[PAIRED_X_CLAIMS].sig2.status, 'failed');

  const pending = memoryStore({ [PAIRED_X_CLAIMS]: { sig3: { signature: 'sig3', mint, wallet: creator, amount: '40', status: 'signed' } } });
  const waiting = { getSignatureStatuses: async () => ({ value: [{ confirmationStatus: 'confirmed' }] }) };
  const result = await claimPairedXReward({ connection: waiting, keeper: Keypair.generate(), mint, quoteMint, wallet: creator,
    xUserId: '42', store: pending, scheduler: {}, rewardStore: {}, maxPolls: 2, sleep: async () => {} });
  assert.equal(result.status, 'verification-pending');
  assert.equal(pending.state[PAIRED_X_CLAIMS].sig3.status, 'signed');
});

test('a new pair-token X claim adds the keeper signature to the wallet-signed funding, journals it, then pays from the vault', async () => {
  const keeper = Keypair.generate(), built = await buildClaim({ share: { claimable: 40n }, wallet: creator });
  // The real disbursement is signed by the router authority (the keeper) as well.
  built.instructions.push(SystemProgram.transfer({ fromPubkey: keeper.publicKey, toPubkey: new PublicKey(ops), lamports: 1 }));
  const prepared = prepareWalletPaidClaim({ instructions: built.instructions, wallet: creator, blockhash });
  const transaction = verifyWalletPaidClaim({ signedTransaction: walletSign(prepared, creatorKey), instructions: built.instructions, wallet: creator, authority: keeper.publicKey });
  const store = memoryStore({}), sent = [];
  const connection = { sendRawTransaction: async raw => { sent.push(Transaction.from(raw)); return 'ok'; },
    getSignatureStatuses: async () => ({ value: [{ confirmationStatus: 'finalized' }] }) };
  const scheduler = { recordDirectFunded: async input => ({ id: input.id }), execute: async () => {} };
  const rewardStore = { read: async () => ({ schedules: Object.fromEntries(Object.keys(store.state[PAIRED_X_CLAIMS] || {}).map(signature =>
    [`paired:${signature}`, { payments: { [creator]: { status: 'paid', finalized: true, balanceDeltaVerified: true, signature: 'vaultPay' } } }])) }) };
  const result = await claimPairedXReward({ connection, keeper, mint, quoteMint, wallet: creator, xUserId: '42', transaction, built,
    lastValidBlockHeight: 201, store, scheduler, rewardStore });
  assert.equal(result.status, 'paid');
  assert.equal(sent.length, 1);
  assert.equal(sent[0].feePayer.toBase58(), creator);
  assert.equal(sent[0].verifySignatures(false), true);
  const [row] = Object.values(store.state[PAIRED_X_CLAIMS]);
  assert.equal(row.status, 'paid');
  assert.equal(row.amount, '40');
  assert.equal(row.lastValidBlockHeight, 201);
});

const env = { FUNDED_V3_PAIRED_TOKEN_WORKER_ENABLED: 'true', FUNDED_V3_CREATOR_WALLET_PAYOUT_ENABLED: 'true',
  FUNDED_V3_PAIRED_PROTOCOL_PAYOUT_ENABLED: 'true', FUNDED_V3_CREATOR_REWARD_FUNDING_ENABLED: 'true',
  FUNDED_V3_FEE_ROUTER_PROGRAM_ID: programId, FUNDED_V3_OPERATIONS_RECIPIENT: ops };

const rpc = (balance = 10_000_000) => ({ getLatestBlockhash: async () => ({ blockhash, lastValidBlockHeight: 300 }),
  getBalance: async () => balance, getMinimumBalanceForRentExemption: async bytes => bytes ? 2_039_280 : 890_880,
  getAccountInfo: async () => null, isBlockhashValid: async () => ({ value: true }), getBlockHeight: async () => 50 });

function routes({ wallet, xUser = null, overrides = {}, connection = rpc() }) {
  const sent = [];
  const handler = createPairedTokenClaimRoutes({ store: { read: async () => ({ launches: { [mint]: launch } }) }, rewardStore: {},
    referralSession: async () => wallet ? { wallet, expiresAt: Date.now() + 60_000 } : null, xSession: async () => xUser ? { user: { id: xUser } } : null,
    solanaCluster: 'devnet', solanaRpcUrl: 'http://rpc', v3AuthorityKeypair: () => Keypair.generate(),
    respond: (res, status, body) => sent.push({ status, body }), env, connectionFactory: () => connection, originAllowed: () => true,
    quoteOf: async () => quoteMint, readCoin: async () => coin, ensureAutomation: async () => assert.fail('record exists'),
    buildClaim, body: async req => req.body || {}, ...overrides });
  const call = (method, path, body) => handler({ method, headers: {}, body }, {}, new URL(`http://app${path}`)).then(handled => ({ handled, ...sent.at(-1) }));
  return { call };
}

test('pair-token claims are approved and paid for by the caller’s wallet, for its own share only', async () => {
  assert.equal(pairedClaimPath(`/api/tokens/${mint}/paired-claim/creator`), true);
  assert.equal(publicWalletSignedV3Post(`/api/tokens/${mint}/paired-claim/referral`), true);
  const submitted = [];
  const submitClaim = async input => { submitted.push(input); return { signature: 'creatorSig', amount: String(input.built.amount) }; };
  const creatorRoute = routes({ wallet: creator, overrides: { submitClaim } });
  const path = `/api/tokens/${mint}/paired-claim/creator`;
  const prepared = await creatorRoute.call('POST', path);
  assert.equal(prepared.status, 202);
  assert.equal(prepared.body.status, 'awaiting-wallet-signature');
  assert.equal(prepared.body.amountUnits, '60');
  assert.equal(prepared.body.transactions.length, 1);
  assert.equal(Transaction.from(Buffer.from(prepared.body.transactions[0], 'base64')).feePayer.toBase58(), creator);
  assert.equal(submitted.length, 0);

  const signed = walletSign(prepared.body.transactions[0], creatorKey);
  const result = await creatorRoute.call('POST', path, { walletSignedTransactions: [signed] });
  assert.equal(result.status, 200);
  assert.equal(result.body.status, 'paid');
  assert.equal(result.body.amountUnits, '60');
  assert.equal(submitted[0].built.amount, 60n);
  assert.equal(submitted[0].signedTransaction, signed);
  assert.equal(submitted[0].wallet, creator);

  const changed = await creatorRoute.call('POST', path, { walletSignedTransactions: [signed, signed] });
  assert.equal(changed.status, 409);
  assert.equal(changed.body.code, 'WALLET_CLAIM_CHANGED');
  const broke = await routes({ wallet: creator, connection: rpc(1000), overrides: { submitClaim } }).call('POST', path);
  assert.equal(broke.status, 409);
  assert.equal(broke.body.code, 'WALLET_FEE_FUNDS_REQUIRED');
  assert.ok(BigInt(broke.body.minimumTopUpLamports) > 2_039_280n, 'the token account rent is part of the shortfall');

  const stranger = await routes({ wallet: key(), overrides: { submitClaim } }).call('POST', path);
  assert.equal(stranger.status, 403);
  const signedOut = await routes({ wallet: null }).call('POST', path);
  assert.equal(signedOut.status, 401);
});

test('pair-token referral claims pay each level to the recorded referrer; X claims need the owning X account', async () => {
  const submitted = [];
  const submitClaim = async input => { submitted.push(input); return { signature: 'refSig', amount: String(input.built.amount) }; };
  const referralRoute = routes({ wallet: referrer, overrides: { submitClaim } });
  const referralPath = `/api/tokens/${mint}/paired-claim/referral`;
  const prepared = await referralRoute.call('POST', referralPath);
  assert.equal(prepared.status, 202);
  assert.deepEqual(prepared.body.levels, [1]);
  const referral = await referralRoute.call('POST', referralPath, { walletSignedTransactions: [walletSign(prepared.body.transactions[0], referrerKey)] });
  assert.equal(referral.status, 200);
  assert.deepEqual(referral.body.payouts, [{ level: 1, amount: '20', signature: 'refSig' }]);
  assert.equal(submitted[0].wallet, referrer);

  const noX = await routes({ wallet: creator }).call('POST', `/api/tokens/${mint}/paired-claim/x`);
  assert.equal(noX.status, 401);
  const otherX = await routes({ wallet: creator, xUser: '7' }).call('POST', `/api/tokens/${mint}/paired-claim/x`);
  assert.equal(otherX.status, 403);
  let xInput;
  const payX = async input => { xInput = input; return { status: 'paid', amount: '40', signature: 'xSig' }; };
  const xRoute = routes({ wallet: creator, xUser: '42', overrides: { payX, schedulerFactory: () => ({}), chainFactory: () => ({}) } });
  const xPath = `/api/tokens/${mint}/paired-claim/x`;
  const xPrepared = await xRoute.call('POST', xPath);
  assert.equal(xPrepared.status, 202);
  assert.equal(typeof xPrepared.body.transaction, 'string');
  assert.equal(xInput, undefined);
  const unsigned = await xRoute.call('POST', xPath, { walletSignedTransaction: xPrepared.body.transaction });
  assert.equal(unsigned.status, 403, 'a claim the wallet has not signed is refused');
  assert.equal(xInput, undefined);
  const x = await xRoute.call('POST', xPath, { walletSignedTransaction: walletSign(xPrepared.body.transaction, creatorKey) });
  assert.equal(x.status, 200);
  assert.equal(x.body.amountUnits, '40');
  assert.equal(xInput.built.amount, 40n);
  assert.equal(xInput.wallet, creator);
  assert.equal(xInput.lastValidBlockHeight, 201);
  assert.equal(xInput.transaction.feePayer.toBase58(), creator);
});

test('pair-token listing needs the wallet session and is off outside Devnet', async () => {
  const listed = await routes({ wallet: creator, overrides: { listRows: async ({ wallet }) => [{ mint, kind: 'creator', wallet }] } })
    .call('GET', `/api/paired-claims?wallet=${creator}`);
  assert.equal(listed.status, 200);
  assert.equal(listed.body.enabled, true);
  assert.equal(listed.body.kinds.x, true);
  assert.equal(listed.body.claims.length, 1);
  const wrong = await routes({ wallet: creator }).call('GET', `/api/paired-claims?wallet=${referrer}`);
  assert.equal(wrong.status, 401);
  const unrelated = await routes({ wallet: creator }).call('GET', '/api/other');
  assert.equal(unrelated.handled, false);
});
