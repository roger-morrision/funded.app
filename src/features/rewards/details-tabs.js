import { categoryTotals } from './overview-model.js';
import { rewardCategory } from './overview-feed.js';

// "Details by category" on the Rewards page: one tab per reward category, the selected
// category's full panel (per-coin claims, sign-in, history links) shown inline below.
// entries: [{ key, label, panel, auto }]. Returns { element, select(key, { focus, scroll, user }) }.
export function mountDetailsTabs(document, entries, { title = 'Details by category', intro = '' } = {}) {
  const section = document.createElement('section');
  section.className = 'rewards-details'; section.id = 'rewards-details';
  section.setAttribute('aria-labelledby', 'rewards-details-title');
  const head = document.createElement('header'); head.className = 'rewards-details-head';
  const heading = document.createElement('h2'); heading.id = 'rewards-details-title'; heading.textContent = title;
  const lead = document.createElement('p'); lead.textContent = intro;
  head.append(heading, lead);
  const bar = document.createElement('div'); bar.className = 'rewards-details-tabs';
  bar.setAttribute('role', 'tablist'); bar.setAttribute('aria-label', title);
  const panels = document.createElement('div'); panels.className = 'rewards-details-panels';
  for (const entry of entries) {
    const tab = document.createElement('button');
    tab.type = 'button'; tab.id = `rewards-tab-${entry.key}`; tab.dataset.detailsTab = entry.key;
    tab.setAttribute('role', 'tab'); tab.setAttribute('aria-controls', `rewards-tabpanel-${entry.key}`);
    const label = document.createElement('span'); label.textContent = entry.label;
    const badge = document.createElement('span'); badge.className = 'rewards-details-badge'; badge.hidden = true;
    tab.append(label, badge); bar.append(tab);
    const panel = document.createElement('div');
    panel.id = `rewards-tabpanel-${entry.key}`; panel.className = 'rewards-details-panel';
    panel.setAttribute('role', 'tabpanel'); panel.setAttribute('aria-labelledby', tab.id); panel.tabIndex = 0;
    panel.append(entry.panel); panels.append(panel);
    Object.assign(entry, { tab, badge, tabPanel:panel });
  }
  section.append(head, bar, panels);

  let current = null, userChose = false;
  function select(key, { focus = false, scroll = false, user = true } = {}) {
    const entry = entries.find(item => item.key === key) || entries[0];
    if (user) userChose = true;
    current = entry.key;
    for (const item of entries) {
      const active = item === entry;
      item.tab.setAttribute('aria-selected', String(active)); item.tab.tabIndex = active ? 0 : -1;
      item.tabPanel.hidden = !active;
    }
    section.dataset.activeTab = entry.key;
    // On a narrow screen the tab bar scrolls sideways: keep the selected tab in view.
    const tab = entry.tab;
    if (tab.offsetLeft < bar.scrollLeft || tab.offsetLeft + tab.offsetWidth > bar.scrollLeft + bar.clientWidth) bar.scrollLeft = Math.max(0, tab.offsetLeft - 12);
    if (focus) entry.tab.focus({ preventScroll:true });
    if (scroll) section.scrollIntoView({ block:'start' });
  }
  bar.addEventListener('click', event => {
    const tab = event.target.closest('[data-details-tab]');
    if (tab) select(tab.dataset.detailsTab);
  });
  bar.addEventListener('keydown', event => {
    const index = entries.findIndex(item => item.tab === document.activeElement);
    if (index < 0) return;
    const last = entries.length - 1;
    const next = { ArrowRight:index === last ? 0 : index + 1, ArrowLeft:index === 0 ? last : index - 1, Home:0, End:last }[event.key];
    if (next === undefined) return;
    event.preventDefault(); select(entries[next].key, { focus:true });
  });

  // Badges: how many coins have unclaimed rewards (Holder rewards: "Auto"). Until the
  // person picks a tab, the first category with something to claim is shown.
  function updateBadges() {
    let firstUnclaimed = null;
    for (const entry of entries) {
      if (entry.auto) { entry.badge.hidden = false; entry.badge.textContent = 'Auto'; entry.badge.dataset.tone = 'auto'; continue; }
      const payload = rewardCategory(entry.key);
      const ready = payload?.status === 'ready';
      const coins = ready ? new Set(payload.rows.filter(row => row.state === 'unclaimed').map(row => row.label.split(' · ')[0])).size
        + (payload.tokens?.unclaimed?.length && !categoryTotals(payload).unclaimed ? 1 : 0) : 0;
      entry.badge.hidden = coins === 0; entry.badge.textContent = String(coins); entry.badge.dataset.tone = 'unclaimed';
      entry.badge.title = `${coins} ${coins === 1 ? 'coin' : 'coins'} with unclaimed rewards`;
      if (coins && !firstUnclaimed) firstUnclaimed = entry.key;
    }
    if (!userChose && firstUnclaimed && firstUnclaimed !== current) select(firstUnclaimed, { user:false });
  }
  globalThis.addEventListener?.('funded:reward-category', updateBadges);
  select(entries[0].key, { user:false }); updateBadges();
  return { element:section, select, get current() { return current; } };
}
