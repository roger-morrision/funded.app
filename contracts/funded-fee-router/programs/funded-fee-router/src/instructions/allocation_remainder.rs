use anchor_lang::prelude::*;
use crate::error::ErrorCode;

/// Splits `delta` (new money since the last call, never the lifetime total)
/// across `units`/`unit_total` using a largest-remainder method, carrying each
/// category's fractional leftover forward in `remainder` for the next call.
///
/// Calling this with a lifetime total and overwriting a category's stored
/// share with a freshly recomputed boundary difference (the previous
/// approach) is not safe: two categories' boundary difference, recomputed
/// from a larger total, is not individually monotonic even though the full
/// set of categories always sums to the total exactly. A category's stored
/// share can therefore come out smaller after a later settlement than it was
/// after an earlier one, and the caller's `new_value - old_value` then
/// underflows permanently.
///
/// Calling this instead with each settlement's own `delta`, then
/// *accumulating* the returned increments (`stored = stored.checked_add(...)`,
/// never overwriting), keeps every category's running total strictly
/// non-decreasing by construction, and bounds the lifetime rounding loss per
/// category to under one lamport forever (not per settlement), since any
/// leftover numerator is carried into the next call rather than discarded.
pub(crate) fn allocate_increment<const N: usize>(
    delta: u64,
    units: [u32; N],
    unit_total: u32,
    remainder: &mut [u64; N],
) -> Result<[u64; N]> {
    require!(
        units.iter().map(|value| u64::from(*value)).sum::<u64>() == u64::from(unit_total),
        ErrorCode::InvalidProtocolFeeRates
    );
    let mut increments = [0u64; N];
    for index in 0..N {
        let numerator = u128::from(delta)
            .checked_mul(u128::from(units[index]))
            .and_then(|value| value.checked_add(u128::from(remainder[index])))
            .ok_or(ErrorCode::AmountOverflow)?;
        let increment = numerator / u128::from(unit_total);
        let leftover = numerator % u128::from(unit_total);
        increments[index] = u64::try_from(increment).map_err(|_| ErrorCode::AmountOverflow)?;
        remainder[index] = u64::try_from(leftover).map_err(|_| ErrorCode::AmountOverflow)?;
    }
    Ok(increments)
}

/// For a value that only ever grows (a cumulative pool, not a per-call
/// amount), advances a persisted per-sub-category `ceiling` by exactly the
/// pool's growth since `pool_base`, using [`allocate_increment`] on that
/// growth. The ceiling is therefore monotonically non-decreasing in `pool` by
/// construction, unlike recomputing it fresh from `pool` every call.
#[allow(clippy::too_many_arguments)]
pub(crate) fn advance_ceiling<const N: usize>(
    pool: u64,
    units: [u32; N],
    unit_total: u32,
    pool_base: &mut u64,
    remainder: &mut [u64; N],
    ceiling: &mut [u64; N],
) -> Result<()> {
    let delta = pool.checked_sub(*pool_base).ok_or(ErrorCode::AmountOverflow)?;
    if delta > 0 {
        let increments = allocate_increment(delta, units, unit_total, remainder)?;
        for index in 0..N {
            ceiling[index] = ceiling[index]
                .checked_add(increments[index])
                .ok_or(ErrorCode::AmountOverflow)?;
        }
        *pool_base = pool;
    }
    Ok(())
}
