// Presentation-only enhancements. This module does not infer on-chain success or enable gated actions.
const byId = id => document.getElementById(id);

function addOnce(parent, key, markup, before = null) {
  if (!parent || byId(key)) return null;
  const holder = document.createElement('div');
  holder.innerHTML = markup.trim();
  const node = holder.firstElementChild;
  if (before?.parentNode === parent) parent.insertBefore(node, before);
  else parent.append(node);
  return node;
}

function simplifyExplore() {
  const advanced = document.querySelector('.explore-advanced-fields');
  const windowFilter = document.querySelector('.filter-row .explore-timeframe');
  const signalFilter = byId('explore-risk-filter')?.closest('label');
  document.querySelector('#explore .network-lock')?.remove();
  document.querySelector('#explore .live-label')?.remove();
  document.querySelector('#explore .explore-hero-stat')?.remove();
  byId('explore-market-kpis')?.remove();
  if (advanced && windowFilter && signalFilter) {
    advanced.prepend(signalFilter);
    advanced.prepend(windowFilter);
  }
  const label = byId('explore-search');
  if (label) label.setAttribute('aria-label', 'Search coins by name, symbol, or address');
  const status = byId('explore-data-status');
  if (status) status.setAttribute('role', 'status');
}

function showLaunchPath() {
  const shell = byId('launch-route-shell');
  addOnce(shell, 'launch-path', `<div class="launch-path" id="launch-path" aria-label="Launch path">
    <div><b>1</b><span><strong>Prepare</strong><small>Add token details and set aside at least 3% for the community.</small></span></div>
    <div><b>2</b><span><strong>Review</strong><small>Check costs, reward shares, and the Solana network.</small></span></div>
    <div><b>3</b><span><strong>Confirm launch</strong><small>Approve in your wallet, then wait for your launch to be confirmed.</small></span></div>
  </div>`);
}

function upgradeProjectsPage() {
  const page = byId('my-launches');
  if (!page) return;
  page.classList.add('projects-page');
  const heading = page.querySelector(':scope > .section-heading');
  if (heading) heading.innerHTML = `<div><p class="eyebrow">Your wallet</p><h1>Your holdings. Your rewards. Together.</h1><p class="projects-lede">Track your tokens, trading activity, and available claims.</p></div><a class="primary-button projects-launch-button" href="#launch">Create a coin <span aria-hidden="true">↗</span></a>`;
  const launchesLabel = page.querySelector('.portfolio-launches-heading .eyebrow');
  if (launchesLabel) launchesLabel.textContent = 'Your launches';
  const creatorPanel = page.querySelector('.role-panel:not(.referral-growth-card)');
  if (!creatorPanel) return;
  creatorPanel.classList.add('projects-panel');
  const head = creatorPanel.querySelector('.role-panel-head');
  if (head) head.innerHTML = `<span class="role-icon creator">◫</span><div><strong>Your launches</strong><small>Coins created with your connected wallet.</small></div><span class="data-badge">Checking launches</span>`;
  const stats = creatorPanel.querySelectorAll('.role-stats > div');
  const labels = [['Total', '0'], ['Not migrated', '—'], ['Migrated', '—']];
  stats.forEach((stat, index) => {
    const [label, value] = labels[index] || labels[0];
    const span = stat.querySelector('span');
    const strong = stat.querySelector('b');
    if (span) span.textContent = label;
    if (strong) strong.textContent = value;
  });
  const list = byId('creator-launch-empty');
  list?.classList.add('projects-list');
  window.dispatchEvent(new Event('funded:projects-view-ready'));
}

function upgradeAnalyticsDashboard() {
  const page = byId('analytics-detail');
  const dashboard = page?.querySelector('.analytics-kpis');
  if (!page || !dashboard) return;
  const heading = page.querySelector(':scope > .section-heading h2');
  const explanation = byId('analytics-range-status');
  if (heading) heading.textContent = 'Richpad at a glance';
  if (explanation) explanation.textContent = 'Checking confirmed activity…';
  // index.html already ships the full card set; rebuilding it would only move the page.
  if (dashboard.querySelector('[data-analytics-metric="wallets"]')) { document.dispatchEvent(new Event('funded:analytics-upgraded')); return; }
  dashboard.classList.add('analytics-kpis-complete');
  dashboard.setAttribute('aria-label', 'Richpad protocol key figures');
  dashboard.innerHTML = `
    <article data-analytics-metric="fees"><span>Fees collected</span><strong>—</strong><small><b>SOL / USD</b>No confirmed fee claims</small></article>
    <article data-analytics-metric="launches"><span>Total launches</span><strong>—</strong><small><b>COUNT</b>Confirmed launches only</small></article>
    <article data-analytics-metric="payouts"><span>Confirmed payments</span><strong>—</strong><small><b>SOL / COUNT</b>Confirmed transfers only</small></article>
    <article data-analytics-metric="volume"><span>Trading volume</span><strong>—</strong><small><b>USD · 24H</b>Confirmed trades</small></article>
    <article data-analytics-metric="airdrops"><span>Community airdrops</span><strong>—</strong><small><b>USD</b>Claimed distributions only</small></article>
    <article data-analytics-metric="referrals"><span>Referral rewards</span><strong>—</strong><small><b>USD</b>Confirmed payments</small></article>
    <article data-analytics-metric="burned"><span>Launch-tier $RICH burns</span><strong>—</strong><small><b>$RICH</b>Confirmed launch burns</small></article>
    <article data-analytics-metric="wallets"><span>Trading wallets</span><strong>—</strong><small><b>COUNT · 24H</b>Confirmed activity</small></article>`;
  document.dispatchEvent(new Event('funded:analytics-upgraded'));
}

function clarifyDataStates() {
  const tradeBadge = document.querySelector('#coin-page .coin-chart-panel .data-badge');
  if (tradeBadge) tradeBadge.textContent = 'Recent trades';
  const payments = byId('payments');
  addOnce(payments?.querySelector('.payments-summary'), 'payments-source-note', `<p id="payments-source-note" class="source-note">Payment history appears after transactions are confirmed. A claim request may take time to show here.</p>`);
  const paymentActivity = byId('payment-list');
  const syncTape = () => { if (byId('open-tape')) byId('open-tape').hidden = !paymentActivity?.querySelector('.payment-history-row'); };
  syncTape();
  if (paymentActivity) new MutationObserver(syncTape).observe(paymentActivity, { childList: true });
  payments?.querySelectorAll('.payment-range, .balance-tabs').forEach(group => { if (group.querySelector('button[disabled]')) group.hidden = true; });
  if (payments?.querySelector('.payment-range[hidden]')) byId('payment-filter-status').hidden = true;
  const analytics = byId('analytics-detail');
  const ranges = analytics?.querySelector('.analytics-range');
  if (ranges?.querySelector('button[disabled]')) ranges.hidden = true;

  const community = byId('community');
  community?.querySelector('.heading-actions')?.removeAttribute('hidden');
  const signalList = community?.querySelector('.signal-list');
  const syncSignals = () => {
    const values = [...(signalList?.querySelectorAll('b') || [])].map(node => node.textContent.trim());
    community?.classList.toggle('signals-unavailable', !values.some(value => value && value !== '—' && value !== '0'));
  };
  syncSignals();
  if (signalList) new MutationObserver(syncSignals).observe(signalList, { childList: true, characterData: true, subtree: true });

  const airdrops = byId('airdrops');
  const programCount = byId('claim-program-count');
  const syncPrograms = () => airdrops?.classList.toggle('no-indexed-programs', /^(?:0\b|$)/.test(programCount?.textContent.trim() || ''));
  syncPrograms();
  if (programCount) new MutationObserver(syncPrograms).observe(programCount, { childList: true, characterData: true, subtree: true });
  byId('claim-wallet-state')?.setAttribute('role', 'status');

  const buybacks = byId('buybacks');
  const actions = buybacks?.querySelector('.buyback-preview-actions');
  if (actions && [...actions.querySelectorAll('button')].every(button => button.disabled)) actions.hidden = true;
  const buybackStatus = byId('buyback-preview-status');
  if (buybackStatus) {
    buybackStatus.textContent = 'Enter an example amount to preview the fee allocation. This example does not move funds.';
    buybackStatus.setAttribute('role', 'status');
  }
}

function clarifyReferrals() {
  const faq = byId('referral-faq');
  const toolkit = document.querySelector('.referral-toolkit');
  if (faq && toolkit) toolkit.after(faq);
}

function addContextPanels() {
  const docs = byId('docs');
  addOnce(docs, 'docs-source-map', `<article class="support-card docs-source-map" id="docs-source-map"><p class="eyebrow">Understanding the app</p><h2>What the numbers mean</h2><div class="source-map-grid"><div><strong>Launch & token</strong><small>Token details and fee recipients are checked against Solana records when available.</small></div><div><strong>Payments & analytics</strong><small>Payment totals include only confirmed transactions found in the available history.</small></div><div><strong>Airdrops & buybacks</strong><small>Planned rewards and burns are shown separately from completed payments and burns.</small></div></div></article>`, docs?.firstElementChild);
  const privacy = byId('privacy');
  addOnce(privacy, 'privacy-safety-steps', `<div class="safety-steps" id="privacy-safety-steps"><div><strong>Before signing</strong><small>Verify Solana, the exact amount, recipient, and program in the review. Standard wallets also show their own signing prompt.</small></div><div><strong>After signing</strong><small>Open the transaction on Solana Explorer and wait for confirmation. A submitted transaction is not a payout receipt.</small></div><div><strong>If something looks wrong</strong><small>Do not submit. Reject a standard-wallet signing prompt if one appears. Never enter a seed phrase or private key into this page.</small></div></div>`);
  const paid = byId('paid');
  addOnce(paid, 'paid-status', `<div class="source-note" id="paid-status"><strong>Current status · Solana preview</strong><span>Fee-route policy can be reviewed before signing. A user-initiated $RICH burn requires a configured Solana mint, an eligible wallet, and on-chain confirmation; check Buy & burn for current availability. Production settlement and automated recipient payouts are not live. Any figures below are allocation policy, not paid totals.</span></div>`, paid?.querySelector('.revenue-model'));
  const profile = byId('profile');
  addOnce(profile, 'profile-source-note', `<p class="source-note" id="profile-source-note">Connect your wallet to check your tokens and rewards. Balances, payments, and eligibility are shown once they can be confirmed on Solana.</p>`, profile?.querySelector('.profile-grid'));
  const wallet = byId('wallet-page');
  addOnce(wallet?.querySelector('.wallet-detail-card'), 'wallet-source-note', `<p class="source-note" id="wallet-source-note">This page verifies an address associated with a token record. Holdings, trades, and payouts for this wallet are not indexed here.</p>`);
}

simplifyExplore();
showLaunchPath();
upgradeProjectsPage();
upgradeAnalyticsDashboard();
clarifyDataStates();
clarifyReferrals();
addContextPanels();

// Back links return to the previous page in the app when there is one (a tap in
// the app or a same-site referrer); otherwise they follow their own link.
{
  const KEY = 'funded.inAppHistory';
  const mark = () => { try { sessionStorage.setItem(KEY, '1'); } catch {} };
  try { if (document.referrer && new URL(document.referrer).origin === location.origin) mark(); } catch {}
  let first = true;
  window.addEventListener('funded:route-change', () => { if (first) { first = false; return; } mark(); });
  window.addEventListener('hashchange', mark);
  document.addEventListener('click', event => {
    const link = event.target.closest?.('[data-app-back]');
    if (!link || event.defaultPrevented || event.button || event.metaKey || event.ctrlKey || event.shiftKey) return;
    let known = false; try { known = sessionStorage.getItem(KEY) === '1'; } catch {}
    if (!known || history.length < 2) return;
    event.preventDefault();
    history.back();
  });
}
