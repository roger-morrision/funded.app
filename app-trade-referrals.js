import { validateProtocolFeeSplit } from './distribution-policy.js';

const DENOMINATOR = 10_000_000n;
const U64_MAX = (1n << 64n) - 1n;
const ALPHABET = '123456789ABCDEFGHJKLMNPQRSTUVWXYZabcdefghijkmnopqrstuvwxyz';
const DEFAULT_ADDRESS = '11111111111111111111111111111111';
// This shared module also loads in unbundled UI fixtures. Validate the exact
// 32-byte base58 identity without pulling the wallet SDK into page startup.
function address(value) {
  if (typeof value !== 'string' || !/^[1-9A-HJ-NP-Za-km-z]{32,44}$/.test(value))
    throw new Error('A valid referral wallet is required.');
  let decoded = 0n;
  for (const char of value) decoded = decoded * 58n + BigInt(ALPHABET.indexOf(char));
  let bytes = value.match(/^1*/)[0].length;
  while (decoded > 0n) { bytes++; decoded >>= 8n; }
  if (bytes !== 32) throw new Error('A referral wallet must decode to exactly 32 bytes.');
  return value;
}
const raw = value => {
  if (typeof value !== 'string' || !/^(0|[1-9]\d*)$/.test(value) || BigInt(value) > U64_MAX)
    throw new Error('Trading-fee referral amounts require exact unsigned raw-unit strings.');
  return BigInt(value);
};

// Shared-pool percentages are converted to the same 10,000,000 gross units
// used by the creator-fee policy: 3% of its 20% pool is 60,000 gross units.
export function createTradeReferralPolicy(split) {
  const checked = validateProtocolFeeSplit(split);
  return { version: 'app-trade-referrals-v1', denominator: String(DENOMINATOR),
    levelUnits: checked.referralLevelPercents.map(percent => String(BigInt(Math.round(percent * 10000)) * 2n)) };
}

export function allocateTradeReferralFee({ feeRaw, trader, upline, policy }) {
  const fee = raw(feeRaw), owner = address(trader);
  if (policy?.version !== 'app-trade-referrals-v1' || policy.denominator !== String(DENOMINATOR)
    || !Array.isArray(policy.levelUnits) || policy.levelUnits.length !== 3)
    throw new Error('The trading-fee referral policy is unavailable.');
  const units = policy.levelUnits.map(raw);
  if (units.reduce((sum, value) => sum + value, 0n) > DENOMINATOR)
    throw new Error('Trading-fee referral allocations exceed the collected fee.');
  if (!Array.isArray(upline) || upline.length > 3)
    throw new Error('A frozen three-level trader referral chain is required.');
  const seen = new Set([owner]);
  const levels = upline.map((value, index) => {
    const recipient = address(value);
    if (recipient === DEFAULT_ADDRESS || seen.has(recipient))
      throw new Error('The trader referral chain contains a self-link or cycle.');
    seen.add(recipient);
    return { level: index + 1, recipient, amountRaw: String(fee * units[index] / DENOMINATOR) };
  });
  const referral = levels.reduce((sum, row) => sum + BigInt(row.amountRaw), 0n);
  return { feeRaw: String(fee), treasuryRaw: String(fee - referral), referralRaw: String(referral), levels };
}
