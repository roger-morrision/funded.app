import { escapeHtml } from '../shared/display.js';

export function referrerMarkup(referrer, state = 'ready') {
  const messages = {
    disconnected: 'Connect your wallet to see who referred you.',
    checking: 'Checking your referral…',
    verification: 'Your wallet is connected. Approve one free sign-in message to see who referred you (no funds move; it lasts one hour).',
    unavailable: 'Referral information is unavailable. Try refreshing shortly.',
  };
  if (messages[state]) return escapeHtml(messages[state]);
  if (referrer === null) return 'No referrer is recorded for this wallet.';
  if (!/^[1-9A-HJ-NP-Za-km-z]{32,44}$/.test(referrer?.wallet || '')) return escapeHtml(messages.unavailable);
  const wallet = referrer.wallet, short = `${wallet.slice(0, 4)}…${wallet.slice(-4)}`;
  const since = Date.parse(referrer.since);
  return `<a href="/wallet/${encodeURIComponent(wallet)}" title="${escapeHtml(wallet)}">${escapeHtml(short)}</a>${referrer.code ? ` · code <strong>${escapeHtml(referrer.code)}</strong>` : ''}${Number.isFinite(since) ? ` · since ${escapeHtml(new Date(since).toLocaleDateString())}` : ''}`;
}

// A connected wallet that is not signed in gets the signature prompt right here,
// not a second connect step.
export function renderReferrer(referrer, state, document = globalThis.document, signIn = null) {
  const node = document.querySelector('#referral-referrer');
  const value = document.querySelector('#referral-referrer-value');
  if (!node || !value) return;
  node.hidden = false;
  value.innerHTML = referrerMarkup(referrer, state);
  if (state !== 'verification' || typeof signIn !== 'function') return;
  const button = document.createElement('button');
  button.type = 'button'; button.className = 'secondary-button referral-referrer-sign-in'; button.textContent = 'Sign in with wallet';
  button.addEventListener('click', async () => { button.disabled = true; try { await signIn(); } finally { button.disabled = false; } });
  value.append(button);
}
