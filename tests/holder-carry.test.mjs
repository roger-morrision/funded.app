import test from 'node:test';
import assert from 'node:assert/strict';
import { applyHolderCarry, consumeHolderCarry, holderCarryMinimum, openHolderCarry, verifyHolderCarry }
  from '../server/holder-carry.mjs';

const MINT = 'Mint1111', MIN = 1_000_000n;
const schedule = (id, periodStart, extra = {}) => ({ id, kind:'holder', mint:MINT, asset:'SOL', periodStart, ...extra });
const leaves = rows => ({ leaves:rows.map(([recipient, amount]) => ({ recipient, amount:String(amount) })) });

test('is off by default and bounds the configured minimum', () => {
  assert.equal(holderCarryMinimum({}), null);
  assert.equal(holderCarryMinimum({ FUNDED_HOLDER_CARRY_FORWARD:'true' }), 1_000_000n);
  assert.equal(holderCarryMinimum({ FUNDED_HOLDER_CARRY_FORWARD:'true', FUNDED_HOLDER_CARRY_MIN_LAMPORTS:'50000' }), 50_000n);
  assert.throws(() => holderCarryMinimum({ FUNDED_HOLDER_CARRY_FORWARD:'true', FUNDED_HOLDER_CARRY_MIN_LAMPORTS:'5' }));
});

test('holds a small share back and pays it with a later share once the minimum is reached', () => {
  const first = applyHolderCarry({ minimumLamports:MIN,
    allocations:[{ wallet:'big', amountLamports:'5000000' }, { wallet:'small', amountLamports:'400000' }] });
  assert.deepEqual(first.leaves, [{ wallet:'big', amountLamports:'5000000' }]);
  assert.deepEqual(first.carry.out, { small:'400000' });
  assert.equal(first.outTotal, '400000');
  const schedules = { s1:schedule('s1', 100, { carry:first.carry }) };

  const open = openHolderCarry(schedules, { mint:MINT, asset:'SOL', beforeStart:200 });
  const second = applyHolderCarry({ minimumLamports:MIN, open,
    allocations:[{ wallet:'big', amountLamports:'5000000' }, { wallet:'small', amountLamports:'700000' }] });
  assert.deepEqual(second.leaves.find(row => row.wallet === 'small'), { wallet:'small', amountLamports:'1100000' });
  assert.deepEqual(second.carry.in, { small:[{ scheduleId:'s1', amount:'400000' }] });
  assert.equal(second.inTotal, '400000');

  schedules.s2 = schedule('s2', 200, { carry:second.carry });
  consumeHolderCarry(schedules, 's2', second.carry.in);
  assert.equal(schedules.s1.carry.consumed.small, 's2');
  assert.equal(openHolderCarry(schedules, { mint:MINT, asset:'SOL', beforeStart:300 }).size, 0);
  // Pool 5,700,000 + carried 400,000 = paid 6,100,000 with nothing held back.
  const proof = verifyHolderCarry({ schedule:schedules.s2, schedules, manifest:leaves([['big', 5000000], ['small', 1100000]]) });
  assert.deepEqual(proof, { inTotal:400000n, outTotal:0n });
});

test('a carried share can be paid only once and only by a later schedule', () => {
  const carry = { minimumLamports:'1000000', out:{ small:'400000' }, in:{}, consumed:{} };
  const schedules = { s1:schedule('s1', 100, { carry }) };
  const carryIn = { small:[{ scheduleId:'s1', amount:'400000' }] };
  consumeHolderCarry(schedules, 's2', carryIn);
  assert.throws(() => consumeHolderCarry(schedules, 's3', carryIn), /already paid/);
  assert.throws(() => consumeHolderCarry(schedules, 's3', { small:[{ scheduleId:'s1', amount:'999' }] }), /missing or changed/);
  assert.equal(openHolderCarry(schedules, { mint:MINT, asset:'SOL', beforeStart:100 }).size, 0, 'same-period rows are not offered');
});

test('a failed consume marks nothing', () => {
  const schedules = { s1:schedule('s1', 100, { carry:{ minimumLamports:'1000000', out:{ a:'1', b:'2' }, in:{}, consumed:{} } }) };
  assert.throws(() => consumeHolderCarry(schedules, 's2', { a:[{ scheduleId:'s1', amount:'1' }], b:[{ scheduleId:'s1', amount:'3' }] }));
  assert.deepEqual(schedules.s1.carry.consumed, {});
});

test('the proof rejects forged, unmarked or unpaid carried shares', () => {
  const source = schedule('s1', 100, { carry:{ minimumLamports:'1000000', out:{ small:'400000' }, in:{}, consumed:{ small:'s2' } } });
  const target = schedule('s2', 200, { carry:{ minimumLamports:'1000000', out:{}, in:{ small:[{ scheduleId:'s1', amount:'400000' }] }, consumed:{} } });
  const schedules = { s1:source, s2:target };
  assert.throws(() => verifyHolderCarry({ schedule:target, schedules, manifest:leaves([['small', 300000]]) }), /not paid/);
  assert.throws(() => verifyHolderCarry({ schedule:target, schedules:{ ...schedules, s1:{ ...source, carry:{ ...source.carry, consumed:{ small:'s9' } } } },
    manifest:leaves([['small', 1100000]]) }), /does not match/);
  const bigOut = schedule('s3', 300, { carry:{ minimumLamports:'1000000', out:{ x:'1000000' }, in:{}, consumed:{} } });
  assert.throws(() => verifyHolderCarry({ schedule:bigOut, schedules, manifest:leaves([['y', 5]]) }), /outside the carry-forward bound/);
  const paidAndHeld = schedule('s4', 400, { carry:{ minimumLamports:'1000000', out:{ y:'5' }, in:{}, consumed:{} } });
  assert.throws(() => verifyHolderCarry({ schedule:paidAndHeld, schedules, manifest:leaves([['y', 5]]) }), /also paid/);
  assert.deepEqual(verifyHolderCarry({ schedule:schedule('s5', 500), schedules, manifest:leaves([['y', 5]]) }), { inTotal:0n, outTotal:0n });
});
