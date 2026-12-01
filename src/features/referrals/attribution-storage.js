import { normalizeReferralCode } from '../../../referral-program.js';

const COOKIE = 'funded_referral_attribution';
const MAX_AGE = 30 * 24 * 60 * 60;

function parse(value) {
  try {
    const attribution = JSON.parse(value || 'null');
    const code = normalizeReferralCode(attribution?.code);
    return code ? { ...attribution, code } : null;
  } catch { return null; }
}

export function readReferralAttribution(key) {
  try {
    const stored = parse(localStorage.getItem(key));
    if (stored) return stored;
  } catch { /* Cookies also work when local storage is blocked. */ }
  try {
    const value = document.cookie.split(';').map(part => part.trim()).find(part => part.startsWith(`${COOKIE}=`));
    const attribution = parse(decodeURIComponent(value?.slice(COOKIE.length + 1) || ''));
    // A cookie remembers the invite; server verification still uses wallet sign-in.
    if (attribution) delete attribution.serverVerified;
    return attribution;
  } catch { return null; }
}

export function writeReferralAttribution(key, attribution) {
  try { localStorage.setItem(key, JSON.stringify(attribution)); } catch {}
  try {
    const { serverVerified, ...invite } = attribution;
    document.cookie = `${COOKIE}=${encodeURIComponent(JSON.stringify(invite))}; Path=/; Max-Age=${MAX_AGE}; SameSite=Lax${window.location.protocol === 'https:' ? '; Secure' : ''}`;
  } catch { /* Local storage remains available when cookies are blocked. */ }
}

export function clearReferralAttribution(key) {
  try { localStorage.removeItem(key); } catch {}
  try { document.cookie = `${COOKIE}=; Path=/; Max-Age=0; SameSite=Lax`; } catch {}
}
