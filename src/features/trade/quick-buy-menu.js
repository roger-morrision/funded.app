import { readQuickBuyPresets, saveQuickBuyPresets, resetQuickBuyPresets, DEFAULT_QUICK_BUY } from './quick-buy-presets.js';

// Table "Buy" buttons open a small menu of the saved quick-buy amounts. The menu
// is fixed-positioned so a scrolling table cannot clip it; its links are the same
// review links coin cards use; choosing one navigates to the trade review.
export function mountQuickBuyMenus(document = globalThis.document, app = null) {
  if (document.documentElement.dataset.quickBuyMenus) return;
  document.documentElement.dataset.quickBuyMenus = 'true';
  let open = null;
  const close = (focus = false) => {
    if (!open) return;
    const { toggle, menu, host } = open; open = null;
    menu.hidden = true; toggle.setAttribute('aria-expanded', 'false');
    host.append(menu);
    if (focus) toggle.focus();
  };
  const place = (toggle, menu) => {
    const box = toggle.getBoundingClientRect();
    menu.style.position = 'fixed';
    menu.style.minWidth = `${Math.max(box.width, 180)}px`;
    const below = box.bottom + 6, height = menu.offsetHeight || 140;
    menu.style.top = `${below + height > innerHeight ? Math.max(8, box.top - height - 6) : below}px`;
    menu.style.left = `${Math.min(Math.max(8, box.right - Math.max(box.width, 180)), innerWidth - 196)}px`;
  };
  document.addEventListener('click', event => {
    const toggle = event.target.closest?.('[data-quick-buy-toggle]');
    if (toggle) {
      event.preventDefault();
      const menu = toggle.parentElement.querySelector('[data-quick-buy-menu]');
      if (open?.toggle === toggle) { close(); return; }
      close();
      const host = menu.parentElement;
      // Escape card transforms, clipping and icon-label hiding rules.
      document.body.append(menu);
      menu.hidden = false; toggle.setAttribute('aria-expanded', 'true'); place(toggle, menu);
      open = { toggle, menu, host };
      menu.querySelector('a')?.focus({preventScroll:true});
      return;
    }
    const option = event.target.closest?.('[data-quick-buy-menu] a[data-review-amount]');
    if (option && app) {
      if(event.defaultPrevented||event.button!==0||event.metaKey||event.ctrlKey||event.shiftKey||event.altKey)return;
      event.preventDefault();
      close();
      void import('./quick-buy.js').then(({ quickBuy }) => quickBuy(app, { mint: option.dataset.reviewBuy, amountSol: option.dataset.reviewAmount, symbol: option.dataset.symbol, dexId: option.dataset.dex, quoteMint: option.dataset.quote }))
        // A page left open across a release cannot fetch the replaced chunk; say so instead of doing nothing.
        .catch(() => app.showToast?.('Quick Buy could not load. Reload the page and try again.'));
      return;
    }
    if (open && !open.menu.contains(event.target)) close();
    else if (open && event.target.closest?.('a')) setTimeout(() => close(), 0);
  });
  document.addEventListener('keydown', event => { if (event.key === 'Escape' && open) close(true); });
  globalThis.addEventListener('scroll', () => {
    if (!open) return;
    const box = open.toggle.getBoundingClientRect();
    if (open.toggle.isConnected && box.bottom > 0 && box.top < innerHeight) place(open.toggle,open.menu);
  }, { passive:true, capture:true });
  globalThis.addEventListener('resize', () => close(), { passive:true });
}

// Cards and tables re-render from live data every few seconds, so a buy's
// progress is kept per mint and re-applied to whichever toggle is on screen.
let progress = null;
const progressFor = mint => (progress && mint && progress.mint === mint ? progress.text : '');
export function setQuickBuyProgress(mint, text, document = globalThis.document) {
  progress = text && mint ? { mint, text } : null;
  for (const toggle of document?.querySelectorAll?.('[data-quick-buy-toggle]') || []) {
    if (toggle.dataset.mint !== mint) continue;
    const symbol = toggle.dataset.symbolLabel || 'token';
    toggle.textContent = text || 'Quick Buy';
    toggle.setAttribute('aria-label', `${text || 'Quick Buy'} ${symbol}`);
    if (text) toggle.setAttribute('aria-busy', 'true'); else toggle.removeAttribute('aria-busy');
  }
}

export function quickBuyMenuMarkup(item, escapeHtml, linksMarkup) {
  const label = escapeHtml(item.symbol || 'token');
  const active = progressFor(item.address);
  const text = escapeHtml(active || 'Quick Buy');
  return `<span class="quick-buy-menu-host has-buy-presets"><button type="button" class="card-review-buy quick-buy-toggle" data-quick-buy-toggle data-mint="${escapeHtml(item.address || '')}" data-symbol-label="${label}"${active ? ' aria-busy="true"' : ''} aria-haspopup="menu" aria-expanded="false" aria-label="${text} ${label}">${text}</button><span class="quick-buy-menu" data-quick-buy-menu role="menu" aria-label="Choose buy amount for ${label}" hidden>${linksMarkup}</span></span>`;
}

// Wallet profile: edit the three quick-buy amounts used across the app.
export function mountQuickBuySettings(document = globalThis.document) {
  const profile = document.getElementById('profile');
  if (!profile || document.getElementById('quick-buy-settings')) return Boolean(profile);
  const form = document.createElement('form');
  form.id = 'quick-buy-settings'; form.className = 'quick-buy-settings panel';
  form.setAttribute('aria-labelledby', 'quick-buy-settings-title');
  const fields = [0, 1, 2].map(index => `<label>Amount ${index + 1}<span class="quick-buy-input"><input name="amount${index}" inputmode="decimal" autocomplete="off" required pattern="\\d+(\\.\\d{1,4})?" aria-describedby="quick-buy-settings-help"><b>SOL</b></span></label>`).join('');
  form.innerHTML = `<h2 id="quick-buy-settings-title">Quick buy</h2><p id="quick-buy-settings-help">The amounts on coin cards and in the Buy menu. Choosing an amount buys it directly after you approve in your wallet.</p><div class="quick-buy-fields">${fields}</div><div class="quick-buy-actions"><button type="submit" class="primary-button">Save amounts</button><button type="button" class="secondary-button" data-quick-buy-reset>Reset to ${DEFAULT_QUICK_BUY.join(' / ')} SOL</button></div><p class="quick-buy-status" role="status" aria-live="polite"></p>`;
  const status = form.querySelector('.quick-buy-status');
  const fill = values => values.forEach((value, index) => { form.elements[`amount${index}`].value = value; });
  fill(readQuickBuyPresets());
  form.addEventListener('submit', event => {
    event.preventDefault();
    try { fill(saveQuickBuyPresets([0, 1, 2].map(index => form.elements[`amount${index}`].value))); status.textContent = 'Saved. Coin cards and Buy menus now use these amounts.'; }
    catch (error) { status.textContent = error.message; }
  });
  form.querySelector('[data-quick-buy-reset]').addEventListener('click', () => { fill(resetQuickBuyPresets()); status.textContent = 'Reset to the default amounts.'; });
  profile.append(form);
  return true;
}
