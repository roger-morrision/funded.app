// Mirrors contracts/funded-fee-router/.../instructions/allocation_remainder.rs.
// Each settlement allocates only its own new amount; every category's fractional
// leftover is carried forward, so a category's running total never decreases and
// the lifetime rounding loss per category stays under one lamport.
const big = value => BigInt(value);

export function allocateIncrement(delta, units, unitTotal, remainder) {
  const total = big(unitTotal), rates = units.map(big), carried = remainder.map(big);
  if (rates.length !== carried.length || rates.reduce((sum, rate) => sum + rate, 0n) !== total)
    throw new Error('Allocation units must sum to the unit total.');
  const numerators = rates.map((rate, index) => big(delta) * rate + carried[index]);
  return { increments: numerators.map(value => value / total), remainder: numerators.map(value => value % total) };
}

// A cumulative pool only grows; the ceiling advances by the pool's growth since poolBase.
export function advanceCeiling(pool, units, unitTotal, { poolBase, remainder, ceiling }) {
  const growth = big(pool) - big(poolBase);
  if (growth < 0n) throw new Error('A cumulative pool cannot shrink.');
  if (growth === 0n) return { poolBase: big(poolBase), remainder: remainder.map(big), ceiling: ceiling.map(big) };
  const next = allocateIncrement(growth, units, unitTotal, remainder);
  return { poolBase: big(pool), remainder: next.remainder,
    ceiling: ceiling.map((value, index) => big(value) + next.increments[index]) };
}

// A settlement moves its categories' increments, which differ from the collected amount only by
// lamports carried into or out of the per-category remainders (fewer than one per category).
export function claimAllocationWithinCarry(allocatedSum, total, categories) {
  const difference = big(allocatedSum) > big(total) ? big(allocatedSum) - big(total) : big(total) - big(allocatedSum);
  return difference < big(categories);
}

// True when `allocated` and `remainder` are exactly what carrying `total` through
// allocateIncrement from zero produces, however the total was split across calls.
export function carryInvariantHolds(total, units, unitTotal, allocated, remainder) {
  const limit = big(unitTotal);
  return units.length === allocated.length && units.length === remainder.length
    && units.every((rate, index) => big(remainder[index]) >= 0n && big(remainder[index]) < limit
      && big(allocated[index]) * limit + big(remainder[index]) === big(total) * big(rate));
}
