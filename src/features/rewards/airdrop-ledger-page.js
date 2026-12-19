// Airdrops page (#airdrops), "ledger" layout: header, wallet bar, KPI tiles,
// one table panel, then link cards that open SOL rewards and verification.
// Moves existing nodes so their IDs, listeners and live updates keep working.
import { icon } from '../../../ui-icons.js';
import { linkWalletText } from '../shared/wallet-links.js';
import { mountHolderAirdropDirectory } from './holder-airdrop-directory.js';
import { $, $$, node } from '../workspace/dom.js';

const TABS = [['all', 'All'], ['awaiting', 'Awaiting migration'], ['delivering', 'Delivering'], ['closed', 'Closed']];
const KPIS = [['all', 'Total airdrops'], ['delivering', 'Delivering now'], ['awaiting', 'Awaiting migration'], ['closed', 'Closed']];

function header(airdrops) {
  const heading = $(':scope > .section-heading', airdrops);
  if (!heading) return null;
  heading.classList.add('ledger-header');
  $('h1', heading)?.before(node('p', 'ledger-eyebrow', 'Reward programs'));
  const lede = $('.airdrop-lede', heading);
  if (lede) lede.textContent = 'Coin tokens sent automatically to $RICH holders when a coin migrates. No claim needed.';
  const howTo = node('a', 'ledger-howto', 'How airdrops work →');
  howTo.href = '#docs/airdrop-policy';
  heading.append(howTo);
  return heading;
}

function walletBar() {
  const bar = node('section', 'ledger-wallet');
  bar.setAttribute('aria-label', 'Wallet eligibility');
  bar.innerHTML = `<span class="ledger-wallet-icon" aria-hidden="true">${icon('wallet')}</span><div class="ledger-wallet-copy"><strong>Your airdrops <span class="ledger-wallet-address"></span></strong><p></p></div><div id="airdrop-funded-balance" class="airdrop-funded-balance" hidden><span>Your $RICH</span><strong aria-live="polite">Checking balance…</strong></div><button type="button" class="primary-button">Connect wallet</button>`;
  $('button', bar).addEventListener('click', () => $('#connect-button')?.click());
  return bar;
}

function syncWallet(bar, directory) {
  const address = document.documentElement.dataset.connectedWallet;
  const label = $('.ledger-wallet-address', bar);
  label.textContent = address ? `${address.slice(0, 4)}…${address.slice(-4)}` : '';
  linkWalletText(label, address);
  $('button', bar).hidden = Boolean(address);
  const data = directory?.dataset || {};
  const received = Number(data.walletReceived || 0), pending = Number(data.walletPending || 0);
  $('p', bar).textContent = !address ? 'Connect the wallet that held $RICH at the snapshot to see your allocations.'
    : Number(data.walletChecked || 0) ? `${received} received · ${pending} awaiting delivery in the airdrops checked so far.`
      : 'No allocations found yet. Airdrops that are delivering are checked for this wallet automatically.';
}

function kpis() {
  const grid = node('div', 'ledger-kpis');
  grid.innerHTML = KPIS.map(([key, label]) => `<article data-kpi="${key}"><span><i aria-hidden="true"></i>${label}</span><strong class="ledger-skeleton-text" aria-busy="true"></strong></article>`).join('');
  return grid;
}

function panel(airdrops) {
  const section = node('section', 'ledger-panel');
  section.setAttribute('aria-label', '$RICH holder airdrops');
  const toolbar = node('div', 'ledger-toolbar');
  toolbar.innerHTML = `<div class="ledger-tabs" role="tablist" aria-label="Airdrop status">${TABS.map(([key, label], index) =>
    `<button type="button" role="tab" id="airdrop-${key}-tab" aria-controls="airdrop-directory" aria-selected="${index === 0}" tabindex="${index === 0 ? 0 : -1}" data-ledger-tab="${key}">${label} <span class="ledger-count">·</span></button>`).join('')}</div>`;
  const tools = $('.airdrop-directory-tools', airdrops);
  if (tools) toolbar.append(tools);
  section.append(toolbar);
  const directory = $('#airdrop-directory', airdrops);
  const pagination = $('#airdrop-directory-pagination', airdrops);
  const detail = $('#airdrop-selected-program', airdrops);
  if (directory) { directory.className = 'ledger-rows'; directory.setAttribute('role', 'tabpanel'); section.append(directory); }
  if (pagination) { pagination.className = 'ledger-pagination'; section.append(pagination); }
  if (detail) { detail.classList.add('ledger-detail'); section.append(detail); }
  return section;
}

function linkCards() {
  const cards = node('div', 'ledger-links');
  cards.innerHTML = `<button type="button" class="ledger-link-card" aria-expanded="false" aria-controls="holder-airdrop-programs"><strong>Coin holder SOL rewards</strong><span>SOL from creator fees, paid automatically to eligible holders.</span><b>Open →</b></button>
    <button type="button" class="ledger-link-card" aria-expanded="false" aria-controls="airdrop-verification"><strong>Verification &amp; history</strong><span>Merkle roots, vault funding, top recipients and delivery receipts.</span><b>Open →</b></button>`;
  cards.addEventListener('click', event => {
    const button = event.target.closest('.ledger-link-card');
    if (!button) return;
    const target = document.getElementById(button.getAttribute('aria-controls'));
    const open = button.getAttribute('aria-expanded') !== 'true';
    for (const other of $$('.ledger-link-card', cards)) {
      const view = document.getElementById(other.getAttribute('aria-controls'));
      const show = other === button && open;
      other.setAttribute('aria-expanded', String(show));
      $('b', other).textContent = show ? 'Hide ↑' : 'Open →';
      if (view) view.hidden = !show;
    }
    if (open && target) target.scrollIntoView({ behavior: 'smooth', block: 'start' });
  });
  return cards;
}

// Hide modules that have nothing verified to show instead of shipping placeholders.
function syncVerification(view) {
  const card = selector => $(selector, view)?.closest('article');
  const leaders = card('#airdrop-top-claimers');
  if (leaders) leaders.hidden = !$('#airdrop-top-claimers .leader-row', view);
  const wallets = $('.airdrop-wallets-card', view);
  if (wallets) wallets.hidden = !$('#unclaimed-wallets tr', view);
  const history = card('#airdrop-history');
  if (history) history.hidden = !$('.notification-row, .history-row', view);
  const rules = card('#airdrop-export-csv');
  if (rules) rules.hidden = Boolean($('#airdrop-export-csv', view)?.disabled);
}

function verification(airdrops) {
  const view = node('section', 'airdrop-workspace ledger-verification');
  view.id = 'airdrop-verification';
  view.setAttribute('aria-label', 'Verification and history');
  view.hidden = true;
  view.innerHTML = '<header class="ledger-subview-head"><h2>Verification &amp; history</h2><p>On-chain checks for each launch, top recipients and delivery receipts.</p></header>';
  for (const selector of ['.airdrop-enhancement-grid.airdrop-trust-grid', '.airdrop-detail-grid', '.airdrop-wallets-card', '.airdrop-enhancement-grid']) {
    for (const item of $$(`:scope > ${selector}`, airdrops)) view.append(item);
  }
  syncVerification(view);
  new MutationObserver(() => syncVerification(view)).observe(view, { childList: true, subtree: true });
  return view;
}

function syncCounts(airdrops, directory) {
  const data = directory.dataset;
  const loading = data.indexStatus !== 'ready' || data.claimsStatus === 'checking';
  // Status counts need verified reserves; with none verified they are unknown, not zero.
  const statusUnknown = !loading && Number(data.verifiedCount || 0) === 0 && Number(data.allCount || 0) > 0;
  const value = key => Number(data[`${key}Count`] || 0);
  for (const tile of $$('.ledger-kpis [data-kpi]', airdrops)) {
    const strong = $('strong', tile);
    strong.classList.toggle('ledger-skeleton-text', loading);
    strong.setAttribute('aria-busy', String(loading));
    strong.textContent = loading ? '' : statusUnknown && tile.dataset.kpi !== 'all' ? '—' : String(value(tile.dataset.kpi));
    tile.title = statusUnknown && tile.dataset.kpi !== 'all' ? 'Airdrop status could not be verified right now' : '';
  }
  const selected = data.selectedTab || 'all';
  for (const button of $$('[data-ledger-tab]', airdrops)) {
    const key = button.dataset.ledgerTab, active = key === selected;
    button.setAttribute('aria-selected', String(active));
    button.tabIndex = active ? 0 : -1;
    $('.ledger-count', button).textContent = (loading || statusUnknown) && key !== 'all' ? '·' : data.indexStatus === 'ready' ? String(value(key)) : '·';
  }
  directory.setAttribute('aria-labelledby', `airdrop-${selected}-tab`);
}

export function mountAirdropLedger(airdrops) {
  if (!airdrops || airdrops.classList.contains('airdrop-ledger')) return;
  airdrops.classList.add('airdrop-ledger');
  // Superseded blocks stay attached (other modules may update them) but hidden.
  for (const selector of [':scope > .airdrop-back', ':scope > .community-airdrop-callout', ':scope > .airdrop-trust', ':scope > .airdrop-directory-head']) {
    for (const item of $$(selector, airdrops)) item.hidden = true;
  }
  const heading = header(airdrops);
  const bar = walletBar();
  const tiles = kpis();
  const table = panel(airdrops);
  const cards = linkCards();
  const subviews = node('div', 'ledger-subviews');
  const anchor = heading || airdrops.firstElementChild;
  if (anchor) anchor.after(bar); else airdrops.prepend(bar);
  bar.after(tiles); tiles.after(table); table.after(cards); cards.after(subviews);
  const holderAnchor = node('span', 'ledger-holder-anchor');
  subviews.append(holderAnchor);
  mountHolderAirdropDirectory(holderAnchor);
  holderAnchor.remove();
  const holder = $('#holder-airdrop-programs');
  if (holder) { subviews.append(holder); holder.hidden = true; }
  subviews.append(verification(airdrops));
  for (const item of $$(':scope > .airdrop-empty', airdrops)) tiles.before(item);

  const directory = $('#airdrop-directory', table);
  if (!directory) return;
  directory.dataset.selectedTab = 'all';
  const select = (key, focus = false) => {
    directory.dataset.selectedTab = key;
    syncCounts(airdrops, directory);
    document.dispatchEvent(new CustomEvent('funded:airdrop-directory-status', { detail: { status: key } }));
    if (focus) $(`[data-ledger-tab="${key}"]`, table)?.focus();
  };
  table.addEventListener('click', event => {
    const tab = event.target.closest('[data-ledger-tab]');
    if (tab) select(tab.dataset.ledgerTab);
  });
  table.addEventListener('keydown', event => {
    if (!event.target.matches('[data-ledger-tab]') || !['ArrowLeft', 'ArrowRight', 'Home', 'End'].includes(event.key)) return;
    event.preventDefault();
    const keys = TABS.map(([key]) => key), index = keys.indexOf(event.target.dataset.ledgerTab);
    const next = event.key === 'Home' ? 0 : event.key === 'End' ? keys.length - 1
      : (index + (event.key === 'ArrowRight' ? 1 : keys.length - 1)) % keys.length;
    select(keys[next], true);
  });
  const refresh = () => { syncCounts(airdrops, directory); syncWallet(bar, directory); };
  new MutationObserver(refresh).observe(directory, { childList: true });
  window.addEventListener('funded:reward-identity-change', refresh);
  refresh();
}
