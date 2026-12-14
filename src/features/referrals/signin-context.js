import { normalizeReferralCode } from '../../../referral-program.js';

const SOURCES = new Set(['x', 'telegram', 'whatsapp', 'facebook', 'linkedin', 'reddit', 'social', 'community', 'creator', 'direct']);
const cleanSource = value => {
  const source = String(value || 'direct').toLowerCase().trim();
  return SOURCES.has(source) ? source : 'direct';
};

// An unselected wallet must never inherit another wallet's saved invite.
export function walletSignInReferralContext({ search = '', attribution = null, wallet = null } = {}) {
  const saved = normalizeReferralCode(attribution?.code);
  if (saved && (!attribution.wallet || (wallet && attribution.wallet === wallet))) {
    return { referralCode:saved, referralSource:cleanSource(attribution.source) };
  }
  const query = new URLSearchParams(search);
  const code = normalizeReferralCode(query.get('ref'));
  if (code) return { referralCode:code, referralSource:cleanSource(query.get('src')) };
  return { referralCode:null, referralSource:null };
}
