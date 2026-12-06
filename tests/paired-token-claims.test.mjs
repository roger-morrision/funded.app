import test from 'node:test';
import assert from 'node:assert/strict';
import { Keypair, PublicKey } from '@solana/web3.js';
import { pairedShares, pairedAutomationRecipients, pairedLaunches, automationRecipients, PAIRED_X_CLAIMS } from '../server/paired-token-claims.mjs';
import { claimPairedXReward } from '../server/paired-token-x-claim.mjs';
import { createPairedTokenClaimRoutes, pairedClaimPath } from '../server/routes/paired-token-claims.mjs';
import { publicWalletSignedV3Post } from '../server/v3-public-post-paths.mjs';

const key = () => Keypair.generate().publicKey.toBase58();
const programId = key(), mint = key(), creator = key(), referrer = key(), ops = key(), quoteMint = key();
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
  const result = await claimPairedXReward({ connection, programId, keeper: Keypair.generate(), launch, quoteMint, wallet: creator,
    xUserId: '42', amount: 0n, store, scheduler, rewardStore });
  assert.deepEqual(result, { status: 'paid', signature: 'pay1', amount: '40', wallet: creator });
  assert.equal(calls[0].asset, quoteMint);
  assert.equal(calls[0].recipient, creator);
  assert.equal(store.state[PAIRED_X_CLAIMS].sig1.status, 'paid');
});

test('a signed pair-token X claim is confirmed first; a failed one is closed before anything new is tried', async () => {
  const store = memoryStore({ [PAIRED_X_CLAIMS]: { sig2: { signature: 'sig2', mint, wallet: creator, amount: '40', status: 'signed' } } });
  const connection = { getSignatureStatuses: async () => ({ value: [{ err: { InstructionError: [] } }] }) };
  await assert.rejects(claimPairedXReward({ connection, programId, keeper: Keypair.generate(), launch, quoteMint, wallet: creator,
    xUserId: '42', amount: 0n, store, scheduler: {}, rewardStore: {} }), /No unclaimed X reward/);
  assert.equal(store.state[PAIRED_X_CLAIMS].sig2.status, 'failed');

  const pending = memoryStore({ [PAIRED_X_CLAIMS]: { sig3: { signature: 'sig3', mint, wallet: creator, amount: '40', status: 'signed' } } });
  const waiting = { getSignatureStatuses: async () => ({ value: [{ confirmationStatus: 'confirmed' }] }) };
  const result = await claimPairedXReward({ connection: waiting, programId, keeper: Keypair.generate(), launch, quoteMint, wallet: creator,
    xUserId: '42', amount: 0n, store: pending, scheduler: {}, rewardStore: {}, maxPolls: 2, sleep: async () => {} });
  assert.equal(result.status, 'verification-pending');
  assert.equal(pending.state[PAIRED_X_CLAIMS].sig3.status, 'signed');
});

const env = { FUNDED_V3_PAIRED_TOKEN_WORKER_ENABLED: 'true', FUNDED_V3_CREATOR_WALLET_PAYOUT_ENABLED: 'true',
  FUNDED_V3_PAIRED_PROTOCOL_PAYOUT_ENABLED: 'true', FUNDED_V3_CREATOR_REWARD_FUNDING_ENABLED: 'true',
  FUNDED_V3_FEE_ROUTER_PROGRAM_ID: programId, FUNDED_V3_OPERATIONS_RECIPIENT: ops };

function routes({ wallet, xUser = null, overrides = {} }) {
  const sent = [];
  const handler = createPairedTokenClaimRoutes({ store: { read: async () => ({ launches: { [mint]: launch } }) }, rewardStore: {},
    referralSession: async () => wallet ? { wallet, expiresAt: Date.now() + 60_000 } : null, xSession: async () => xUser ? { user: { id: xUser } } : null,
    solanaCluster: 'devnet', solanaRpcUrl: 'http://rpc', v3AuthorityKeypair: () => Keypair.generate(),
    respond: (res, status, body) => sent.push({ status, body }), env, connectionFactory: () => ({}), originAllowed: () => true,
    quoteOf: async () => quoteMint, readCoin: async () => coin, ensureAutomation: async () => assert.fail('record exists'), ...overrides });
  const call = (method, path) => handler({ method, headers: {} }, {}, new URL(`http://app${path}`)).then(handled => ({ handled, ...sent.at(-1) }));
  return { call };
}

test('pair-token claim routes pay the caller’s own share only', async () => {
  assert.equal(pairedClaimPath(`/api/tokens/${mint}/paired-claim/creator`), true);
  assert.equal(publicWalletSignedV3Post(`/api/tokens/${mint}/paired-claim/referral`), true);
  const paid = [];
  const payCreator = async input => { paid.push(input); return { signature: 'creatorSig' }; };
  const creatorRoute = routes({ wallet: creator, overrides: { payCreator } });
  const result = await creatorRoute.call('POST', `/api/tokens/${mint}/paired-claim/creator`);
  assert.equal(result.status, 200);
  assert.equal(result.body.status, 'paid');
  assert.equal(result.body.amountUnits, '60');
  assert.equal(paid[0].amount, 60n);
  assert.equal(paid[0].quoteMint, quoteMint);

  const stranger = await routes({ wallet: key(), overrides: { payCreator } }).call('POST', `/api/tokens/${mint}/paired-claim/creator`);
  assert.equal(stranger.status, 403);
  const signedOut = await routes({ wallet: null }).call('POST', `/api/tokens/${mint}/paired-claim/creator`);
  assert.equal(signedOut.status, 401);
});

test('pair-token referral claims pay each level to the recorded referrer; X claims need the owning X account', async () => {
  const protocol = [];
  const payProtocol = async input => { protocol.push(input); return { signature: 'refSig' }; };
  const referral = await routes({ wallet: referrer, overrides: { payProtocol } }).call('POST', `/api/tokens/${mint}/paired-claim/referral`);
  assert.equal(referral.status, 200);
  assert.deepEqual(referral.body.payouts, [{ level: 1, amount: '20', signature: 'refSig' }]);
  assert.equal(protocol[0].category, 2);
  assert.equal(protocol[0].recipient, referrer);

  const noX = await routes({ wallet: creator }).call('POST', `/api/tokens/${mint}/paired-claim/x`);
  assert.equal(noX.status, 401);
  const otherX = await routes({ wallet: creator, xUser: '7' }).call('POST', `/api/tokens/${mint}/paired-claim/x`);
  assert.equal(otherX.status, 403);
  let xInput;
  const payX = async input => { xInput = input; return { status: 'paid', amount: '40', signature: 'xSig' }; };
  const x = await routes({ wallet: creator, xUser: '42', overrides: { payX, schedulerFactory: () => ({}), chainFactory: () => ({}) } })
    .call('POST', `/api/tokens/${mint}/paired-claim/x`);
  assert.equal(x.status, 200);
  assert.equal(x.body.amountUnits, '40');
  assert.equal(xInput.amount, 40n);
  assert.equal(xInput.wallet, creator);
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
