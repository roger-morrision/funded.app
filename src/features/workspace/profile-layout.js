// Profile as a standard settings page: a section list on the left and grouped panels
// on the right. Existing nodes are moved (ids, listeners and state are kept); pieces
// that other modules append later are routed into their section when they appear.
const SECTIONS = [
  { id: 'wallet', title: 'Wallet', pieces: ['.profile-grid', ':scope > .flow-note', ':scope > .source-note'] },
  { id: 'preferences', title: 'Preferences', pieces: ['.workspace-preference', '#trade-preferences-details', '#notification-preferences-details', '#quick-buy-settings-details', '#primary-token-settings'] },
  { id: 'accounts', title: 'Linked accounts & activity', pieces: ['.workspace-shortcuts', ':scope > button'] },
  { id: 'support', title: 'Help & support', pieces: ['#issue-reports-details', '.page-cleanup-guide[data-guide="profile"]', ':scope > .flow-panel'] },
];
const pendingReports = new WeakSet();
const reportListeners = new WeakSet();

export function layoutProfile(document = globalThis.document) {
  const page = document.getElementById('profile');
  if (!page) return;
  // These controls can arrive after the experience module's disclosure pass.
  for (const [id, label] of [['quick-buy-settings', 'Quick buy amounts'], ['issue-reports', 'Report a problem']]) {
    const target = page.querySelector(`#${id}`);
    if (!target || target.parentElement?.matches('details.settings-disclosure')) continue;
    const details = document.createElement('details');
    details.id = `${id}-details`; details.className = 'ui-disclosure settings-disclosure';
    if (id === 'issue-reports' && pendingReports.has(document)) {
      details.open = true; pendingReports.delete(document);
    }
    const summary = document.createElement('summary');
    summary.id = `${id}-summary`; summary.textContent = label;
    target.before(details); details.append(summary, target);
    target.setAttribute('aria-labelledby', summary.id);
    const heading = target.querySelector(':scope > h2'); if (heading) heading.hidden = true;
  }
  let shell = page.querySelector(':scope > .settings-shell');
  if (!shell) {
    shell = document.createElement('div');
    shell.className = 'settings-shell';
    const nav = document.createElement('nav');
    nav.className = 'settings-nav';
    nav.setAttribute('aria-label', 'Profile sections');
    const body = document.createElement('div');
    body.className = 'settings-body';
    for (const section of SECTIONS) {
      const button = document.createElement('button');
      button.type = 'button';
      button.textContent = section.title;
      button.dataset.settingsTarget = section.id;
      // Buttons, not hash links: a hash would change the app route.
      button.addEventListener('click', () => {
        const target = document.getElementById(`settings-${section.id}-title`);
        target?.focus({ preventScroll: true });
        target?.scrollIntoView({ behavior: document.defaultView?.matchMedia('(prefers-reduced-motion: reduce)').matches ? 'instant' : 'smooth', block: 'start' });
        nav.querySelectorAll('button').forEach(item => item.setAttribute('aria-current', String(item === button)));
      });
      nav.append(button);
      const panel = document.createElement('section');
      panel.id = `settings-${section.id}`;
      panel.className = 'settings-panel';
      panel.setAttribute('aria-labelledby', `settings-${section.id}-title`);
      const heading = document.createElement('h2');
      heading.id = `settings-${section.id}-title`;
      heading.tabIndex = -1;
      heading.textContent = section.title;
      panel.append(heading);
      body.append(panel);
    }
    nav.querySelector('button')?.setAttribute('aria-current', 'true');
    shell.append(nav, body);
    const heading = page.querySelector(':scope > .section-heading');
    if (heading) heading.after(shell); else page.prepend(shell);
  }
  for (const section of SECTIONS) {
    const panel = shell.querySelector(`#settings-${section.id}`);
    for (const selector of section.pieces) {
      for (const node of page.querySelectorAll(selector.startsWith(':scope') ? selector : `:scope > ${selector}`)) {
        if (node === shell) continue;
        panel.append(node);
      }
    }
  }
}

export function mountProfileLayout(document = globalThis.document) {
  if (!reportListeners.has(document)) {
    document.addEventListener('click', event => {
      if (!event.target.closest?.('[data-report-context]')) return;
      const details = document.getElementById('issue-reports-details');
      if (details) details.open = true; else pendingReports.add(document);
    });
    reportListeners.add(document);
  }
  const start = () => {
    const page = document.getElementById('profile');
    if (!page) return false;
    layoutProfile(document);
    new MutationObserver(() => layoutProfile(document)).observe(page, { childList: true });
    return true;
  };
  if (start()) return;
  const observer = new MutationObserver(() => { if (start()) observer.disconnect(); });
  observer.observe(document.body, { childList: true, subtree: true });
}
