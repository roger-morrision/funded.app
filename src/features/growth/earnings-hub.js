// Keep wallet receipts and X account payments explicitly scoped to their identities.
import { el, sol, lamports, getJSON, nextUtcHour, nextUtcMidnight, countdown } from './format.js';

export function mountEarningsHub(app, document = globalThis.document) {
  const host = document.querySelector('#payments .rewards-page-header');
  if (!host || document.getElementById('earnings-hub')) return Boolean(host);
  const hub = el(document, 'section', 'earnings-hub');
  hub.id = 'earnings-hub';
  hub.setAttribute('aria-labelledby', 'earnings-hub-title');
  hub.innerHTML = `<div class="earnings-total"><p class="eyebrow">Wallet received</p><strong id="earnings-hub-title" data-earnings-total>—</strong>
    <p class="earnings-total-note" data-earnings-note>Connect a wallet to see what it has earned.</p>
    <button type="button" class="primary-button earnings-connect" data-earnings-connect>Connect wallet</button><div class="earnings-breakdown" data-earnings-breakdown></div></div>
    <div class="earnings-x-total"><p class="eyebrow">X account paid</p><strong data-earnings-x-paid>Sign in with X</strong><p class="earnings-total-note">Confirmed X payouts across receiving wallets.</p><a href="#payments/x">View X rewards →</a></div>`;
  // The page's only wallet prompt; each reward row below opens its own claim panel.
  const connect = hub.querySelector('[data-earnings-connect]');
  connect.addEventListener('click', () => document.querySelector('#connect-button')?.click());
  host.after(hub);
  const upcoming = el(document, 'section', 'earnings-upcoming');
  upcoming.setAttribute('aria-label', 'Upcoming reward cycles');
  upcoming.innerHTML = '<h2>Upcoming payouts</h2><ul class="earnings-next" data-earnings-next></ul>';
  document.querySelector('#rewards-overview')?.append(upcoming);
  const total = hub.querySelector('[data-earnings-total]'), note = hub.querySelector('[data-earnings-note]');
  const breakdown = hub.querySelector('[data-earnings-breakdown]'), next = upcoming.querySelector('[data-earnings-next]');
  const xPaid = hub.querySelector('[data-earnings-x-paid]');
  function renderIdentity() {
    const wallet = app.connectedWalletAddress || '';
    const connected = document.querySelector('#x-sign-in')?.dataset.connected === 'true';
    const status = document.querySelector('#x-identity-status')?.textContent || '';
    xPaid.textContent = connected ? document.querySelector('#x-claim-claimed-value')?.textContent?.replace('—', 'Unavailable') || 'Unavailable' : 'Sign in with X';
    xPaid.title = xPaid.textContent;
    const walletStatus = document.querySelector('[data-rewards-wallet-status]');
    if (walletStatus) { walletStatus.textContent = wallet ? `${wallet.slice(0,4)}…${wallet.slice(-4)}` : 'Wallet not connected'; walletStatus.title = wallet; }
    const xStatus = document.querySelector('[data-rewards-x-status]');
    if (xStatus) xStatus.textContent = connected ? status.replace(/^Connected as /, '') : 'X not connected';
  }
  let loadedFor = null, loadedAt = 0, serial = 0;

  // A countdown only for payouts that actually run; otherwise say they are not active.
  // null = not yet known (countdown shown as before).
  const running = { holder: null, bonus: null };
  void getJSON('/api/rewards/automatic').then(data => { running.holder = data ? data.status === 'active' : null; renderNext(); });
  void getJSON('/api/daily-bonus').then(data => { running.bonus = data ? data.payoutEnabled === true : null; renderNext(); });
  // Only payouts that are switched on are listed; switched-off ones are simply left out.
  function renderNext() {
    const now = Date.now();
    const rows = [
      running.holder !== false && ['Holder SOL rewards', `in ${countdown(nextUtcHour(now), now)}`, 'Automatic each completed UTC hour, from that hour’s collected fees'],
      running.bonus !== false && ['Daily bonus snapshot', `in ${countdown(nextUtcMidnight(now), now)}`, 'Top 3 per category, paid after 00:00 UTC'],
    ].filter(Boolean);
    next.replaceChildren(...rows.map(([title, when, detail]) => {
      const item = el(document, 'li');
      item.append(el(document, 'strong', null, title), el(document, 'b', null, when), el(document, 'small', null, detail));
      return item;
    }));
    if (next.parentElement) next.parentElement.hidden = !rows.length;
  }

  async function load() {
    const wallet = app.connectedWalletAddress || '';
    connect.hidden = Boolean(wallet);
    if (!wallet) {
      serial++;
      loadedFor = null; total.textContent = '—'; total.title = ''; breakdown.replaceChildren();
      note.textContent = 'Connect a wallet to see what it has earned.'; return;
    }
    if (loadedFor === wallet && Date.now() - loadedAt < 60_000) return;
    loadedFor = wallet; loadedAt = Date.now(); const id = ++serial;
    total.textContent = 'Checking…'; total.title = ''; note.textContent = 'Reading verified receipts for this wallet.';
    breakdown.replaceChildren();
    const data = await getJSON(`/api/rewards/totals?wallet=${encodeURIComponent(wallet)}`);
    if (id !== serial || app.connectedWalletAddress !== wallet) return;
    const rewards = lamports(data?.rewardsLamports), bonus = lamports(data?.bonusLamports);
    if (rewards == null && bonus == null) {
      loadedFor = null;
      total.textContent = 'Unavailable'; note.textContent = 'Verified totals are unavailable right now. Unavailable does not mean zero.';
      breakdown.replaceChildren(); return;
    }
    const received = (rewards ?? 0n) + (bonus ?? 0n);
    total.textContent = `${rewards == null || bonus == null ? '≥ ' : ''}${sol(received,9)}`;
    total.title = total.textContent;
    note.textContent = `${rewards == null || bonus == null ? 'Partial total. ' : ''}Holder, creator and daily bonus payments to this wallet. X and referral payouts are separate.`;
    const chips = [['Holder & creator SOL', rewards == null ? 'Unavailable' : sol(rewards,9)], ['Daily bonus', bonus == null ? 'Unavailable' : sol(bonus,9)]];
    if (Array.isArray(data?.airdrops)) chips.push(['Token airdrops', `${data.airdrops.length} token${data.airdrops.length === 1 ? '' : 's'}`]);
    breakdown.replaceChildren(...chips.map(([label, value]) => {
      const chip = el(document, 'span', 'earnings-chip'); chip.append(el(document, 'small', null, label), el(document, 'b', null, value)); return chip;
    }));
  }

  renderNext(); renderIdentity(); void load();
  globalThis.setInterval?.(renderNext, 30_000);
  globalThis.setInterval?.(() => { if (!document.hidden && /^#(payments|rewards)/.test(location.hash)) void load(); }, 60_000);
  globalThis.addEventListener?.('funded:reward-identity-change', () => { renderIdentity(); void load(); });
  globalThis.addEventListener?.('hashchange', () => { if (/^#(payments|rewards)/.test(location.hash)) void load(); });
  return true;
}
