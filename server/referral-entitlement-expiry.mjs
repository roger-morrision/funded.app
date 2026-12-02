// Referral rewards must be claimed within 30 days of the fee settlement that
// created them. After that the amount stays in the app operations wallet; no
// funds move, and there is no reclaim path. The rule is enforced only once
// FUNDED_REFERRAL_EXPIRY_EFFECTIVE_AT has passed, so the notice can be shown
// first. Entitlements that already exist use the same 30 days from their own
// settlement time.
export const REFERRAL_ENTITLEMENT_TTL_MS = 30 * 24 * 60 * 60 * 1000;

export function referralEntitlementWindow({ collection, env = process.env, now = Date.now() } = {}) {
  const startedAt = Date.parse(collection?.recordedAt || '');
  const effectiveAt = Date.parse(env?.FUNDED_REFERRAL_EXPIRY_EFFECTIVE_AT || '');
  const enforced = Number.isFinite(effectiveAt) && now >= effectiveAt;
  if (!Number.isFinite(startedAt)) return { expiresAt: null, enforced, expired: false };
  const expiresMs = startedAt + REFERRAL_ENTITLEMENT_TTL_MS;
  return { expiresAt: new Date(expiresMs).toISOString(), enforced, expired: enforced && now >= expiresMs };
}
