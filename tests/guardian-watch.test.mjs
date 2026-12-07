import test from 'node:test';
import assert from 'node:assert/strict';
import { Keypair, PublicKey } from '@solana/web3.js';
import bs58 from 'bs58';
import { createGuardianWatch } from '../server/guardian-watch.mjs';
import { cycleIntent, cycleIntentRecorder, intentMismatch } from '../server/guardian-cycle-intents.mjs';
import { rewardDiscriminator } from '../server/reward-rent.mjs';
import { MAINNET_ROUTER_LEN, ROUTER_BASE_LEN, deriveRouterHeader } from '../protocol-guard.js';

const programId = Keypair.generate().publicKey.toBase58();
const vault = Keypair.generate().publicKey.toBase58();

function cycleAccount({ root = 'aa', total = 1_000_000n, distributed = 0n, reserved = 1, payoutAt = 2_000_000_000, leafCount = 3 } = {}) {
  const data = Buffer.alloc(174);
  rewardDiscriminator('account', 'RewardCycle').copy(data, 0);
  new PublicKey(vault).toBuffer().copy(data, 8);
  Buffer.alloc(32, 7).copy(data, 40);
  Buffer.from(root.padEnd(64, '0'), 'hex').copy(data, 72);
  // asset 32 zero bytes = SOL
  data.writeBigUInt64LE(total, 136); data.writeBigUInt64LE(distributed, 144);
  data.writeBigInt64LE(1_900_000_000n, 152); data.writeBigInt64LE(BigInt(payoutAt), 160);
  data.writeUInt32LE(leafCount, 168); data[172] = 255; data[173] = reserved;
  return { data, owner: new PublicKey(programId) };
}
const intentFor = (address, account) => cycleIntent({ cycle: address, expected: {
  vault, cycleId: '07'.repeat(32), root: account.data.subarray(72, 104).toString('hex'), asset: 'SOL',
  totalAmount: account.data.readBigUInt64LE(136), cutoffAt: 1_900_000_000, payoutAt: Number(account.data.readBigInt64LE(160)), leafCount: account.data.readUInt32LE(168) } });

function setup({ cycles = {}, intents = {}, guardianOnChain = null, paused = false, readFails = false } = {}) {
  const guardian = Keypair.generate();
  const header = Buffer.alloc(MAINNET_ROUTER_LEN);
  new PublicKey(guardianOnChain || guardian.publicKey).toBuffer().copy(header, ROUTER_BASE_LEN);
  header[ROUTER_BASE_LEN + 32] = paused ? 1 : 0;
  const sent = [], alerts = [];
  const connection = {
    getAccountInfo: async key => key.equals(deriveRouterHeader(new PublicKey(programId))) ? { data: header } : null,
    getProgramAccounts: async (_program, { filters }) => Object.entries(cycles)
      .filter(([, account]) => bs58.encode(account.data.subarray(0, 8)) === filters[0].memcmp.bytes)
      .map(([address, account]) => ({ pubkey: new PublicKey(address), account })),
  };
  const watch = createGuardianWatch({ connection, programId, guardian,
    readIntents: async () => { if (readFails) throw new Error('ENOENT ledger'); return intents; },
    sendAlert: async alert => alerts.push(alert),
    send: async instructions => { sent.push(instructions); return `sig${sent.length}`; },
    logger: { warn() {}, error() {} } });
  return { watch, sent, alerts, guardian };
}

test('a cycle matching its recorded intent is left alone', async () => {
  const address = Keypair.generate().publicKey.toBase58(), account = cycleAccount();
  const t = setup({ cycles: { [address]: account }, intents: { [address]: intentFor(address, account) } });
  const result = await t.watch.tick();
  assert.equal(result.suspicious, 0);
  assert.equal(t.sent.length, 0);
  assert.equal(t.alerts.length, 0);
});

test('a cycle with no intent is cancelled once, the protocol is paused and the admin is alerted', async () => {
  const address = Keypair.generate().publicKey.toBase58();
  const t = setup({ cycles: { [address]: cycleAccount() } });
  const result = await t.watch.tick();
  assert.equal(result.suspicious, 1);
  assert.equal(t.sent.length, 2, 'pause then cancel');
  assert.equal(t.sent[1][0].keys.at(-1).pubkey.toBase58(), address);
  assert.match(t.alerts[0].subject, /unexpected reward cycle/);
  await t.watch.tick();
  assert.equal(t.sent.length, 2, 'not cancelled twice');
});

test('a cycle whose root or amount differs from its intent is cancelled', async () => {
  const address = Keypair.generate().publicKey.toBase58(), account = cycleAccount();
  const intent = intentFor(address, cycleAccount({ total: 5n }));
  const t = setup({ cycles: { [address]: account }, intents: { [address]: intent }, paused: true });
  await t.watch.tick();
  assert.equal(t.sent.length, 1, 'already paused: cancel only');
  assert.match(t.alerts[0].lines.join(' '), /totalAmount/);
});

test('paid-out and unreserved cycles are ignored', async () => {
  const a = Keypair.generate().publicKey.toBase58(), b = Keypair.generate().publicKey.toBase58();
  const t = setup({ cycles: { [a]: cycleAccount({ distributed: 1_000_000n }), [b]: cycleAccount({ reserved: 0 }) } });
  assert.equal((await t.watch.tick()).suspicious, 0);
});

test('unreadable intents never cancel anything', async () => {
  const address = Keypair.generate().publicKey.toBase58();
  const t = setup({ cycles: { [address]: cycleAccount() }, readFails: true });
  const result = await t.watch.tick();
  assert.equal(result.ok, false);
  assert.equal(t.sent.length, 0);
  assert.match(t.alerts[0].subject, /cannot read cycle intents/);
});

test('a watcher that is not the on-chain guardian only alerts', async () => {
  const address = Keypair.generate().publicKey.toBase58();
  const t = setup({ cycles: { [address]: cycleAccount() }, guardianOnChain: Keypair.generate().publicKey });
  await t.watch.tick();
  assert.equal(t.sent.length, 0);
  assert.ok(t.alerts.some(a => /cannot act/.test(a.subject)));
  assert.ok(t.alerts.some(a => /NOT cancelled/.test(a.lines.join(' '))));
});

test('intents are recorded once and a conflicting second intent is refused', async () => {
  let state = {};
  const store = { transaction: async fn => { const next = structuredClone(state); await fn(next); state = next; } };
  const record = cycleIntentRecorder(store, { now: () => 't' });
  const address = Keypair.generate().publicKey.toBase58(), account = cycleAccount();
  const intent = intentFor(address, account);
  await record(intent);
  await record(intent);
  assert.equal(state.guardianCycleIntents[address].recordedAt, 't');
  await assert.rejects(record({ ...intent, root: 'ff'.repeat(32) }), /different intent/);
  assert.deepEqual(intentMismatch(null, {}), ['no-intent']);
  assert.throws(() => cycleIntent({ cycle: address, expected: { vault } }), /missing cycleId/);
});
