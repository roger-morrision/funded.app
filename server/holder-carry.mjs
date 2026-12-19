// Small holder shares carry forward per wallet instead of becoming a tiny payment.
// A share below the minimum stays in the reward vault, unreserved, as part of its
// schedule's remainder. It is recorded on that schedule as carry.out and paid once
// the same wallet's carried total plus a later share reaches the minimum. Every
// carried amount is consumed at most once, by exactly one later schedule.
//
// Schedule fields (absent on schedules prepared before carry-forward):
//   carry.minimumLamports  string
//   carry.out              { [wallet]: amount }  this schedule's own shares held back
//   carry.in               { [wallet]: [{ scheduleId, amount }] }  earlier shares paid here
//   carry.consumed         { [wallet]: scheduleId }  which later schedule paid carry.out
const units = (value, label) => {
  if (typeof value !== 'string' || !/^(0|[1-9]\d*)$/.test(value)) throw new Error(`${label} must be unsigned integer units.`);
  return BigInt(value);
};

export const HOLDER_CARRY_DEFAULT_MINIMUM_LAMPORTS = 1_000_000n; // 0.001 SOL

// Off unless FUNDED_HOLDER_CARRY_FORWARD=true. The minimum is bounded so a typo
// cannot hold every share back indefinitely.
export function holderCarryMinimum(env = process.env) {
  if (env.FUNDED_HOLDER_CARRY_FORWARD !== 'true') return null;
  const raw = String(env.FUNDED_HOLDER_CARRY_MIN_LAMPORTS ?? '').trim();
  if (!raw) return HOLDER_CARRY_DEFAULT_MINIMUM_LAMPORTS;
  if (!/^[1-9]\d*$/.test(raw) || BigInt(raw) < 1_000n || BigInt(raw) > 100_000_000n)
    throw new Error('FUNDED_HOLDER_CARRY_MIN_LAMPORTS must be 1,000 to 100,000,000 lamports.');
  return BigInt(raw);
}

// Unconsumed carried shares from earlier periods of one mint and asset, oldest first.
export function openHolderCarry(schedules, { mint, asset, beforeStart }) {
  if (!Number.isSafeInteger(beforeStart)) throw new Error('A period start is required to read carried shares.');
  const open = new Map();
  const rows = Object.values(schedules || {}).filter(row => row?.kind === 'holder' && row.mint === mint
    && row.asset === asset && row.periodStart < beforeStart && row.carry?.out)
    .sort((a, b) => a.periodStart - b.periodStart || String(a.id).localeCompare(String(b.id)));
  for (const row of rows) {
    for (const [wallet, amount] of Object.entries(row.carry.out)) {
      if (row.carry.consumed?.[wallet]) continue;
      const list = open.get(wallet) || [];
      list.push({ scheduleId:row.id, amount:String(units(amount, 'Carried share')) });
      open.set(wallet, list);
    }
  }
  return open;
}

// Pure: turns pro-rata allocations into payable leaves plus carry records.
export function applyHolderCarry({ allocations, open = new Map(), minimumLamports }) {
  const minimum = BigInt(minimumLamports);
  if (minimum <= 0n) throw new Error('A positive carry-forward minimum is required.');
  const leaves = [], carryOut = {}, carryIn = {};
  let outTotal = 0n, inTotal = 0n;
  for (const row of allocations) {
    const share = units(row.amountLamports, 'Holder share');
    const carried = open.get(row.wallet) || [];
    const carriedTotal = carried.reduce((sum, item) => sum + BigInt(item.amount), 0n);
    const due = share + carriedTotal;
    if (due >= minimum) {
      leaves.push({ wallet:row.wallet, amountLamports:String(due) });
      if (carried.length) { carryIn[row.wallet] = carried.map(item => ({ ...item })); inTotal += carriedTotal; }
    } else if (share > 0n) {
      carryOut[row.wallet] = String(share);
      outTotal += share;
    }
  }
  return { leaves, carry:{ minimumLamports:String(minimum), out:carryOut, in:carryIn, consumed:{} },
    outTotal:String(outTotal), inTotal:String(inTotal) };
}

// Marks each source schedule's carried share as paid by `scheduleId`. Throws if
// any share is already consumed or differs, so a share can never be paid twice.
export function consumeHolderCarry(schedules, scheduleId, carryIn) {
  const marks = Object.entries(carryIn || {}).flatMap(([wallet, items]) => items.map(item => ({ wallet, item })));
  for (const { wallet, item } of marks) { // check all before marking any
    const source = schedules?.[item.scheduleId];
    if (!source?.carry?.out || source.carry.out[wallet] !== item.amount) throw new Error('Carried holder share is missing or changed.');
    if (source.carry.consumed?.[wallet]) throw new Error('Carried holder share was already paid.');
  }
  for (const { wallet, item } of marks) {
    const source = schedules[item.scheduleId];
    source.carry.consumed ||= {};
    source.carry.consumed[wallet] = scheduleId;
  }
}

// Proof side: returns the carried amounts this schedule adds and holds back, after
// checking every incoming share against its source schedule and this manifest.
export function verifyHolderCarry({ schedule, schedules, manifest }) {
  const carry = schedule.carry;
  if (!carry) return { inTotal:0n, outTotal:0n };
  let inTotal = 0n, outTotal = 0n;
  for (const [wallet, amount] of Object.entries(carry.out || {})) {
    const value = units(amount, 'Carried share');
    if (value <= 0n || value >= units(carry.minimumLamports, 'Carry minimum')) throw new Error('Carried share is outside the carry-forward bound.');
    if (manifest.leaves.some(leaf => leaf.recipient === wallet)) throw new Error('A carried wallet was also paid in the same schedule.');
    outTotal += value;
  }
  for (const [wallet, items] of Object.entries(carry.in || {})) {
    const leaf = manifest.leaves.find(row => row.recipient === wallet);
    let carried = 0n;
    for (const item of items) {
      const source = schedules?.[item.scheduleId];
      if (!source || source.kind !== 'holder' || source.mint !== schedule.mint || source.asset !== schedule.asset
        || source.periodStart >= schedule.periodStart || source.carry?.out?.[wallet] !== item.amount
        || source.carry.consumed?.[wallet] !== schedule.id) throw new Error('Carried holder share does not match its source schedule.');
      carried += units(item.amount, 'Carried share');
    }
    if (!leaf || BigInt(leaf.amount) < carried) throw new Error('Carried holder share is not paid by this manifest.');
    inTotal += carried;
  }
  return { inTotal, outTotal };
}
