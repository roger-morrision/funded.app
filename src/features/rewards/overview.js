import { getJSON, nextUtcHour, nextUtcMidnight, countdown } from '../growth/format.js';
import { CATEGORIES, categoryTotals } from './overview-model.js';
import { buildBoard, renderCard, renderSidebar, renderNext } from './overview-view.js';
import { publishRewardCategory, rewardCategory } from './overview-feed.js';
import { createHolderLoader } from './overview-holder.js';
import { onClaimStage } from '../shared/claim-stage.js';

// Rewards overview (sidebar totals + one card per category). Every claim goes through the
// category's existing claim button, so the wallet flow, progress and toasts are unchanged.
export function mountRewardsOverview(app, document = globalThis.document) {
  const host = document.querySelector('#rewards-overview');
  if (!host || document.getElementById('rewards-board')) return Boolean(host);
  const refs = buildBoard(document);
  host.prepend(refs.board);
  const busy = new Set();
  const walletConnected = () => Boolean(app.connectedWalletAddress);
  const xConnected = () => document.querySelector('#x-sign-in')?.dataset.connected === 'true';
  // Before a panel has answered, show what is already known about the identity.
  const payloadFor = category => {
    const payload = rewardCategory(category.key);
    if (category.needs === 'wallet' && !walletConnected()) return { status:'wallet' };
    if (category.needs === 'x' && !xConnected() && payload?.status !== 'unavailable') return { status:'x-signin' };
    return payload || { status:'loading' };
  };
  const payloads = () => Object.fromEntries(CATEGORIES.map(category => [category.key, payloadFor(category)]));
  const hasUnclaimed = payload => {
    const totals = categoryTotals(payload);
    return payload?.status === 'ready' && (totals.unclaimed > 0n || Boolean(payload.tokens?.unclaimed?.length));
  };
  const claimBlocked = (category, payload) => {
    if (!hasUnclaimed(payload)) return 'Nothing to claim right now.';
    if (!walletConnected()) return 'Connect the wallet that should receive these rewards.';
    return '';
  };
  const claimable = () => CATEGORIES.filter(category => !category.auto && !claimBlocked(category, payloadFor(category)));
  const ctx = { busy, walletConnected:walletConnected(), categories:CATEGORIES, claimBlocked, claimAllAvailable:() => claimable().length > 0 };

  function render() {
    ctx.walletConnected = walletConnected();
    const all = payloads();
    for (const category of CATEGORIES) renderCard(refs, category, all[category.key], ctx);
    renderSidebar(refs, all, ctx);
    renderIdentity();
  }

  // Wallet and X chips in the page header.
  function renderIdentity() {
    const wallet = app.connectedWalletAddress || '';
    const walletStatus = document.querySelector('[data-rewards-wallet-status]');
    if (walletStatus) { walletStatus.textContent = wallet ? `${wallet.slice(0, 4)}…${wallet.slice(-4)}` : 'Wallet not connected'; walletStatus.title = wallet; }
    const xStatus = document.querySelector('[data-rewards-x-status]');
    const status = document.querySelector('#x-identity-status')?.textContent || '';
    if (xStatus) xStatus.textContent = xConnected() ? status.replace(/^Connected as /, '') : 'X not connected';
  }

  // Waits until the claim the button started has finished (its panel clears data-claiming).
  async function waitForClaim(category, timeoutMs = 15 * 60_000) {
    const started = Date.now();
    await new Promise(resolve => setTimeout(resolve, 50));
    while (document.querySelector(category.host)?.dataset.claiming && Date.now() - started < timeoutMs)
      await new Promise(resolve => setTimeout(resolve, 400));
  }
  async function claim(category) {
    const button = document.querySelector(category.claim);
    if (!button || button.disabled) {
      app.showToast?.(`${category.name}: the claim is not ready yet. Open Full history to check this category.`);
      return false;
    }
    busy.add(category.key); render();
    try { button.click(); await waitForClaim(category); }
    finally { busy.delete(category.key); render(); }
    return true;
  }
  // Claim all = each category's own "Claim all", one after another (each asks the wallet).
  async function claimAll() {
    if (busy.size) return;
    const queue = claimable();
    try {
      for (const [index, category] of queue.entries()) { ctx.queue = { index:index + 1, total:queue.length }; await claim(category); }
    } finally { ctx.queue = null; render(); }
  }

  refs.board.addEventListener('click', event => {
    const target = event.target.closest('[data-board-action]');
    if (!target || target.disabled) return;
    const category = CATEGORIES.find(item => item.key === target.dataset.boardCategory);
    const action = target.dataset.boardAction;
    if (action === 'connect') document.querySelector('#connect-button')?.click();
    else if (action === 'x-signin') document.querySelector('#x-sign-in')?.click();
    else if (action === 'signin') document.querySelector(category?.signin || '#creator-claim-panel button')?.click();
    else if (action === 'claim' && category) void claim(category);
    else if (action === 'claim-all') void claimAll();
    else if (action === 'focus' && category) {
      const card = refs.cards[category.key];
      card.scrollIntoView({ block:'start', behavior:'smooth' });
      card.querySelector('h2')?.setAttribute('tabindex', '-1'); card.querySelector('h2')?.focus({ preventScroll:true });
    }
  });

  // Next payouts: scheduled times of payouts that are switched on (no amounts are published).
  const running = { holder:null, bonus:null };
  void getJSON('/api/rewards/automatic').then(data => { running.holder = data ? data.status === 'active' : null; updateNext(); });
  void getJSON('/api/daily-bonus').then(data => { running.bonus = data ? data.payoutEnabled === true : null; updateNext(); });
  function updateNext() {
    const now = Date.now();
    renderNext(refs, [
      running.holder === true && ['Holder SOL cycle', `in ${countdown(nextUtcHour(now), now)}`, 'Automatic each completed UTC hour, from that hour’s collected fees'],
      running.bonus === true && ['Daily bonus snapshot', `in ${countdown(nextUtcMidnight(now), now)}`, 'Top 3 per category, paid after 00:00 UTC'],
    ].filter(Boolean));
  }

  const loadHolder = createHolderLoader(app);
  let shownWallet = app.connectedWalletAddress || '';
  const onRewardsPage = () => /^#(payments|rewards)/.test(globalThis.location?.hash || '');
  globalThis.addEventListener?.('funded:reward-category', render);
  globalThis.addEventListener?.('funded:reward-identity-change', () => {
    // Never show one wallet's lists under another: wait for the panels to answer again.
    const wallet = app.connectedWalletAddress || '';
    if (wallet !== shownWallet) {
      shownWallet = wallet;
      for (const key of ['creator', 'referral']) publishRewardCategory(key, { status:wallet ? 'loading' : 'wallet' });
    }
    void loadHolder(); render();
  });
  globalThis.addEventListener?.('hashchange', () => { if (onRewardsPage()) void loadHolder(); });
  globalThis.setInterval?.(updateNext, 30_000);
  globalThis.setInterval?.(() => { if (!document.hidden && onRewardsPage()) void loadHolder(); }, 60_000);
  onClaimStage(() => { if (busy.size) render(); });
  updateNext(); render(); void loadHolder();
  return true;
}
