import test from 'node:test';
import assert from 'node:assert/strict';
import { PublicKey } from '@solana/web3.js';
import { buildRewardManifest } from '../reward-merkle.js';
import { rewardAddresses } from '../server/automatic-reward-chain.mjs';
import { rewardDiscriminator } from '../server/reward-rent.mjs';
import { auditHolderSchedule, assertPaidManifestCoverage } from '../scripts/devnet-e2e/reward-receipts.mjs';

const key = n => new PublicKey(Buffer.alloc(32, n));
function fixture() {
  const program = key(1), authority = key(2), mint = key(3), recipient = key(4);
  const manifest = buildRewardManifest({ cycleId: '05'.repeat(32), allocations: [{ recipient: String(recipient), amount: '100' }] });
  const { vault, cycle } = rewardAddresses({ programId: program, authority, mint, cycleId: manifest.cycleId });
  const bytes = Buffer.alloc(179);
  rewardDiscriminator('account', 'RewardBitmapCycle').copy(bytes); vault.toBuffer().copy(bytes, 8);
  Buffer.from(manifest.cycleId, 'hex').copy(bytes, 40); Buffer.from(manifest.root, 'hex').copy(bytes, 72);
  bytes.writeBigUInt64LE(100n, 136); bytes.writeBigUInt64LE(100n, 144);
  bytes.writeBigInt64LE(1000n, 152); bytes.writeBigInt64LE(1000n, 160);
  bytes.writeUInt32LE(1, 168); bytes.writeUInt32LE(1, 174); bytes[178] = 1;
  const data = Buffer.alloc(24); rewardDiscriminator('global', 'payout_bitmap_sol').copy(data);
  data.writeBigUInt64LE(100n, 8);
  const tx = { slot: 20, blockTime: 1001, transaction: { signatures: ['sig'], message: {
    accountKeys: [authority, vault, key(6), cycle, recipient, program], header: { numRequiredSignatures: 1 },
    instructions: [{ programIdIndex: 5, accounts: [0, 1, 2, 3, 4], data }],
  } }, meta: { err: null, fee: 5, preBalances: [1000, 1000, 1, 100, 100, 1], postBalances: [995, 900, 1, 100, 200, 1] } };
  const schedule = { id: 'holder', mint: String(mint), kind: 'holder', status: 'paid', cutoffAt: 1000, payoutAt: 1000,
    cycle: String(cycle), manifest, payments: { [recipient]: { status: 'paid', signature: 'sig', amount: '100', amountReceived: '100', finalized: true, balanceDeltaVerified: true, bitmap: true } } };
  const connection = { getAccountInfo: async () => ({ owner: program, data: bytes }), getTransaction: async () => tx };
  return { programId: String(program), authority: String(authority), schedule, connection, bytes, tx };
}

test('historical holder audit binds frozen cycle, Merkle leaf, vault debit and recipient credit', async () => {
  const f = fixture();
  const result = await auditHolderSchedule(f);
  assert.equal(result.recipients, 1); assert.equal(result.amount, '100');
  f.tx.meta.postBalances[4] = 199;
  await assert.rejects(auditHolderSchedule(f), /recipient|payout.*proof/i);
});

test('holder audit rejects a claimed-paid leaf without its on-chain bitmap bit', async () => {
  const f = fixture(); f.bytes[178] = 0;
  await assert.rejects(auditHolderSchedule(f), /bitmap/i);
});

test('holder audit refuses rounded RPC balances even when their difference matches', async () => {
  const f = fixture(); f.tx.meta.preBalances[4] = 2 ** 53; f.tx.meta.postBalances[4] = 2 ** 53 + 100;
  await assert.rejects(auditHolderSchedule(f), /exact|integer/i);
});

test('paid manifest coverage rejects missing recipients rather than verifying only saved rows', () => {
  const f = fixture(); delete f.schedule.payments[String(key(4))];
  assert.throws(() => assertPaidManifestCoverage(f.schedule), /missing|paid/i);
});
