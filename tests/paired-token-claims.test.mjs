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

test('pair-token execution stays unavailable despite enabled flags and injected transports', async () => {
  assert.equal(pairedClaimPath(`/api/tokens/${mint}/paired-claim/creator`), true);
  assert.equal(publicWalletSignedV3Post(`/api/tokens/${mint}/paired-claim/referral`), true);
  for(const [kind,wallet,xUser] of [['creator',creator,null],['referral',referrer,null],['x',creator,'42']]){
    const route=routes({wallet,xUser,overrides:{submitClaim:async()=>assert.fail('no unarchived claim'),payX:async()=>assert.fail('no unproved funding')}});
    const result=await route.call('POST',`/api/tokens/${mint}/paired-claim/${kind}`,{walletSignedTransactions:['untrusted'],walletSignedTransaction:'untrusted'});
    assert.equal(result.status,503);assert.equal(result.body.code,'PAIRED_CLAIM_ARCHIVE_UNAVAILABLE');
    assert.equal(result.body.retryable,false);assert.equal(result.body.transaction,undefined);
  }
});

test('paired execution preserves wallet and X-session authentication before its unavailable response', async () => {
  const creatorPath=`/api/tokens/${mint}/paired-claim/creator`,xPath=`/api/tokens/${mint}/paired-claim/x`;
  assert.equal((await routes({wallet:null}).call('POST',creatorPath)).status,401);
  assert.equal((await routes({wallet:creator}).call('POST',xPath)).status,401);
  assert.equal((await routes({wallet:creator,overrides:{originAllowed:()=>false}}).call('POST',creatorPath)).status,403);
  assert.equal((await routes({wallet:creator,overrides:{env:{...env,FUNDED_V3_PAIRED_TOKEN_WORKER_ENABLED:'false'}}}).call('POST',creatorPath)).status,503);
});

test('pair-token listing needs the wallet session and is off outside Devnet', async () => {
  const listed = await routes({ wallet: creator, overrides: { listRows: async ({ wallet }) => [{ mint, kind: 'creator', wallet }] } })
    .call('GET', `/api/paired-claims?wallet=${creator}`);
  assert.equal(listed.status, 200);
  assert.equal(listed.body.enabled, true);
  assert.equal(listed.body.kinds.x, false);
  assert.equal(listed.body.executionUnavailable.code,'PAIRED_CLAIM_ARCHIVE_UNAVAILABLE');
  assert.equal(listed.body.claims.length, 1);
  const wrong = await routes({ wallet: creator }).call('GET', `/api/paired-claims?wallet=${referrer}`);
  assert.equal(wrong.status, 401);
  const unrelated = await routes({ wallet: creator }).call('GET', '/api/other');
  assert.equal(unrelated.handled, false);
});
