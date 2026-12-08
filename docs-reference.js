import { documentationTopics as topics } from './src/features/help/docs-topics.js';
import { filterDocumentationTopics } from './src/features/help/docs-topic-filter.js';
import './src/features/help/guidance.css';

function initializeRewardActionsScroll(article) {
  const table = article.querySelector('.reward-actions-scroll');
  const help = article.querySelector('#reward-actions-scroll-help');
  if (!table || !help) return () => {};
  const update = () => {
    const overflowing = table.clientWidth > 0 && table.scrollWidth > table.clientWidth + 1;
    help.hidden = !overflowing;
    table.toggleAttribute('data-overflowing', overflowing);
    if (overflowing) {
      table.setAttribute('tabindex', '0');
      table.setAttribute('aria-describedby', help.id);
    } else {
      table.removeAttribute('tabindex');
      table.removeAttribute('aria-describedby');
    }
  };
  if (window.ResizeObserver) {
    let frame;
    const observer = new ResizeObserver(() => {
      cancelAnimationFrame(frame);
      frame = requestAnimationFrame(update);
    });
    observer.observe(table);
    observer.observe(table.querySelector('table'));
    update();
    return () => { observer.disconnect(); cancelAnimationFrame(frame); };
  }
  window.addEventListener('resize', update);
  update();
  return () => window.removeEventListener('resize', update);
}

export function mountDocsReference(root) {
  if (!root || root.querySelector('.docs-guide-layout')) return;
  const shell = document.createElement('div');
  shell.className = 'docs-guide-layout';
  const nav = document.createElement('nav');
  nav.className = 'docs-guide-nav';
  nav.setAttribute('aria-label', 'Documentation topics');
  nav.innerHTML = '<a class="docs-back" href="#overview">← Back to home</a>';
  const search = document.createElement('div');
  search.className = 'docs-guide-search';
  search.innerHTML = '<label for="docs-guide-search">Search guides</label><div class="docs-guide-search-controls"><input id="docs-guide-search" type="search" autocomplete="off" placeholder="Search topics" aria-controls="docs-guide-topic-results"><button type="button" aria-label="Clear search" title="Clear search" disabled>Clear</button></div><p class="docs-guide-count" role="status" aria-live="polite" aria-atomic="true"></p>';
  const input = search.querySelector('input');
  const clear = search.querySelector('button');
  const count = search.querySelector('[role="status"]');
  const results = document.createElement('div');
  results.className = 'docs-guide-topic-results';
  results.id = 'docs-guide-topic-results';
  const empty = document.createElement('p');
  empty.className = 'docs-guide-no-results';
  empty.textContent = 'No guides match your search. Clear search to see all guides.';
  empty.hidden = true;
  const browse = document.createElement('button');
  browse.type = 'button'; browse.className = 'docs-guide-browse';
  browse.textContent = 'Browse guides';
  browse.setAttribute('aria-label', 'Browse guides');
  browse.setAttribute('aria-controls', 'docs-guide-browser');
  const browser = document.createElement('div');
  browser.id = 'docs-guide-browser'; browser.className = 'docs-guide-browser';
  browser.append(nav.querySelector('.docs-back'), search, results);
  nav.append(browse, browser);
  const narrowGuide = matchMedia('(max-width:820px)');
  let mobileBrowserOpen = false;
  const syncBrowser = () => {
    const open = !narrowGuide.matches || mobileBrowserOpen;
    browse.hidden = !narrowGuide.matches;
    browse.setAttribute('aria-expanded', String(open));
    browser.hidden = !open;
  };
  browse.addEventListener('click', () => { mobileBrowserOpen = !mobileBrowserOpen; syncBrowser(); });
  narrowGuide.addEventListener('change', () => {
    // Keep a focused search or guide link visible through a breakpoint change.
    if (narrowGuide.matches && browser.contains(document.activeElement)) mobileBrowserOpen = true;
    else if (!narrowGuide.matches && document.activeElement === browse) {
      browser.hidden = false;
      search.querySelector('input').focus({ preventScroll: true });
    }
    syncBrowser();
  });
  syncBrowser();
  const article = document.createElement('article');
  article.className = 'docs-guide-article';
  article.id = 'docs-guide-article';
  article.tabIndex = -1;
  const flat = topics.flatMap(group => group.items);
  let selected = 0;
  let releaseScroll = () => {};
  const buttons = new Map();
  const groups = [];
  let composing = false;
  let announcement;
  const filter = () => {
    const matches = new Set(filterDocumentationTopics(topics, input.value).map(topic => topic.id));
    for (const [id, button] of buttons) button.hidden = !matches.has(id);
    for (const group of groups) group.node.hidden = !group.ids.some(id => matches.has(id));
    empty.hidden = matches.size > 0;
    clear.disabled = input.value.length === 0;
    clearTimeout(announcement);
    announcement = setTimeout(() => {
      count.textContent = matches.size === flat.length ? `${flat.length} guides`
        : matches.size === 0 ? 'No guides found' : `${matches.size} of ${flat.length} guides`;
    }, 300);
  };
  const revealTopic = button => {
    if (document.activeElement !== button || !button.isConnected || !button.getClientRects().length) return;
    const style = getComputedStyle(button);
    const extent = (parseFloat(style.outlineWidth) || 0) + Math.max(0, parseFloat(style.outlineOffset) || 0);
    let rect = button.getBoundingClientRect();
    const clip = results.getBoundingClientRect();
    const top = clip.top + results.clientTop, bottom = top + results.clientHeight;
    if (rect.top - extent < top) results.scrollTop -= top - rect.top + extent;
    else if (rect.bottom + extent > bottom) results.scrollTop += rect.bottom + extent - bottom;
    rect = button.getBoundingClientRect();
    const header = document.querySelector('.topbar'), mobile = document.querySelector('.mobile-workspace-nav');
    const viewTop = header?.getClientRects().length ? Math.max(0, header.getBoundingClientRect().bottom) : 0;
    const viewBottom = mobile?.getClientRects().length ? Math.min(innerHeight, mobile.getBoundingClientRect().top) : innerHeight;
    if (rect.top - extent < viewTop) window.scrollBy({ left: 0, top: Math.floor(rect.top - extent - viewTop), behavior: 'instant' });
    else if (rect.bottom + extent > viewBottom) window.scrollBy({ left: 0, top: Math.ceil(rect.bottom + extent - viewBottom), behavior: 'instant' });
  };
  input.addEventListener('input', event => { if (!composing && !event.isComposing) filter(); });
  input.addEventListener('compositionstart', () => { composing = true; clearTimeout(announcement); });
  input.addEventListener('compositionend', () => { composing = false; filter(); });
  clear.addEventListener('click', () => { composing = false; input.value = ''; filter(); input.focus(); });
  const indexFromHash = () => flat.findIndex(topic => location.hash === `#docs/${topic.id}`);
  const select = (index, focus = false, updateHash = true) => {
    selected = (index + flat.length) % flat.length;
    const topic = flat[selected];
    for (const [id, button] of buttons) {
      const active = id === topic.id;
      button.classList.toggle('active', active);
      if (active) button.setAttribute('aria-current', 'page');
      else button.removeAttribute('aria-current');
    }
    const priorFocus = article.contains(document.activeElement) ? document.activeElement : null;
    let interveningFocus = false;
    const trackFocus = event => { if (event.target !== priorFocus) interveningFocus = true; };
    if (priorFocus) document.addEventListener('focusin', trackFocus, true);
    try {
      releaseScroll();
      article.innerHTML = `<p class="eyebrow">${topics.find(group => group.items.includes(topic)).group}</p><h1>${topic.title}</h1><div class="docs-guide-body">${typeof topic.body === 'function' ? topic.body() : topic.body}</div><a class="docs-guide-link" href="${topic.href}">${topic.link} →</a><div class="docs-guide-next"><span>NEXT →</span><button type="button">${flat[(selected + 1) % flat.length].title}</button></div>`;
      releaseScroll = initializeRewardActionsScroll(article);
      article.querySelector('.docs-guide-next button').addEventListener('click', () => select(selected + 1, true));
    } finally {
      if (priorFocus) document.removeEventListener('focusin', trackFocus, true);
    }
    if (focus || priorFocus && !priorFocus.isConnected && !interveningFocus && document.activeElement === document.body) {
      article.focus({ preventScroll: true });
    }
    if (updateHash && location.hash !== `#docs/${topic.id}`) location.hash = `#docs/${topic.id}`;
  };
  for (const group of topics) {
    const groupNode = document.createElement('div');
    groups.push({ node: groupNode, ids: group.items.map(topic => topic.id) });
    const label = document.createElement('p');
    label.className = 'docs-guide-group';
    label.textContent = group.group;
    groupNode.append(label);
    for (const topic of group.items) {
      const button = document.createElement('button');
      button.type = 'button';
      button.dataset.docsTopic = topic.id;
      button.textContent = topic.title;
      button.setAttribute('aria-controls', article.id);
      button.addEventListener('click', () => select(flat.indexOf(topic), true));
      buttons.set(topic.id, button);
      groupNode.append(button);
    }
    results.append(groupNode);
  }
  results.append(empty);
  count.textContent = `${flat.length} guides`;
  results.addEventListener('focusin', event => {
    if (event.target.matches('button[data-docs-topic]')) requestAnimationFrame(() => revealTopic(event.target));
  });
  results.addEventListener('keydown', event => {
    if (!['ArrowDown', 'ArrowUp'].includes(event.key) || !event.target.matches('button[data-docs-topic]')) return;
    const visible = [...buttons.values()].filter(button => !button.hidden);
    if (!visible.length) return;
    event.preventDefault();
    const next = (visible.indexOf(event.target) + (event.key === 'ArrowDown' ? 1 : -1) + visible.length) % visible.length;
    visible[next].focus();
  });
  shell.append(nav, article);
  const placeholder = root.querySelector(':scope > .docs-guide-loading');
  const oldCards = [...root.querySelectorAll(':scope > .support-card')];
  if (oldCards.length) {
    const more = document.createElement('details');
    more.className = 'docs-more';
    more.innerHTML = '<summary>More guides and service details</summary>';
    const grid = document.createElement('div');
    grid.className = 'docs-more-grid';
    grid.append(...oldCards);
    more.append(grid);
    root.append(more);
  }
  if (placeholder) placeholder.replaceWith(shell);
  else root.prepend(shell);
  let pendingListingReveal = null;
  const retireListingReveal = () => {
    if (!pendingListingReveal) return;
    cancelAnimationFrame(pendingListingReveal.frame);
    pendingListingReveal.anchor.removeEventListener('focusout', retireListingReveal, true);
    document.removeEventListener('focusin', trackListingFocus, true);
    pendingListingReveal = null;
  };
  const trackListingFocus = event => {
    if (pendingListingReveal && event.target !== pendingListingReveal.anchor) retireListingReveal();
  };
  article.addEventListener('focusin', event => {
    const anchor = event.target;
    if (!event.isTrusted || !anchor.matches?.('.docs-guide-body a[href="#list"]')) return;
    retireListingReveal();
    const hash = location.hash, topicId = flat[selected].id;
    if (hash !== `#docs/${topicId}` || !document.body.classList.contains('page-route-docs')) return;
    const request = pendingListingReveal = { anchor, article, hash, topicId, frame: 0 };
    anchor.addEventListener('focusout', retireListingReveal, true);
    document.addEventListener('focusin', trackListingFocus, true);
    // Preserve native focus; cancel an obscuring in-flight scroll only when needed.
    request.frame = requestAnimationFrame(() => {
      if (pendingListingReveal !== request) return;
      const eligible = location.hash === hash && flat[selected].id === topicId
        && document.body.classList.contains('page-route-docs') && root.isConnected
        && root.contains(request.article) && request.article === article && article.isConnected
        && article.getClientRects().length && getComputedStyle(article).visibility === 'visible'
        && anchor.isConnected && article.contains(anchor) && anchor.getClientRects().length
        && getComputedStyle(anchor).visibility === 'visible' && document.activeElement === anchor
        && anchor.matches(':focus-visible');
      if (!eligible) { retireListingReveal(); return; }
      const visibleChrome = (element, positions) => element?.getClientRects().length
        && getComputedStyle(element).visibility !== 'hidden'
        && positions.includes(getComputedStyle(element).position);
      const header = document.querySelector('.topbar'), nav = document.querySelector('.mobile-workspace-nav');
      const fixedHeader = visibleChrome(header, ['fixed', 'sticky']), fixedNav = visibleChrome(nav, ['fixed']);
      const top = fixedHeader ? Math.max(0, header.getBoundingClientRect().bottom) : 0;
      const bottom = fixedNav ? Math.min(innerHeight, nav.getBoundingClientRect().top) : innerHeight;
      const rect = anchor.getBoundingClientRect(), style = getComputedStyle(anchor);
      const outline = style.outlineStyle === 'none' ? 0
        : (parseFloat(style.outlineWidth) || 0) + Math.max(0, parseFloat(style.outlineOffset) || 0);
      const delta = fixedHeader && rect.top - outline < top ? rect.top - outline - top
        : fixedNav && rect.bottom + outline > bottom ? rect.bottom + outline - bottom : 0;
      retireListingReveal();
      window.scrollBy({ left: 0, top: delta > 0 ? Math.ceil(delta) : Math.floor(delta), behavior: 'instant' });
    });
  });
  let pendingReturn = null;
  const retireReturn = () => {
    if (!pendingReturn) return;
    cancelAnimationFrame(pendingReturn.frame);
    document.removeEventListener('focusin', retireReturn, true);
    pendingReturn = null;
  };
  window.addEventListener('hashchange', event => {
    retireReturn();
    retireListingReveal();
    const index = indexFromHash();
    let interveningRenderFocus = false;
    const trackRenderFocus = () => { interveningRenderFocus = true; };
    document.addEventListener('focusin', trackRenderFocus, true);
    try {
      if (index >= 0 && index !== selected) select(index, false, false);
      else if (location.hash === '#docs' && selected !== 0) select(0, false, false);
    } finally {
      document.removeEventListener('focusin', trackRenderFocus, true);
    }
    if (interveningRenderFocus) return;
    // App route notifications can be synthetic Events without browser URL fields.
    // They may refresh content, but cannot prove a browser-Back focus transition.
    let previous, destination;
    try { previous = new URL(event.oldURL); destination = new URL(event.newURL); }
    catch { return; }
    const fromDocs = previous.hash === '#docs' || previous.hash.startsWith('#docs/');
    if (fromDocs || index < 0 || destination.href !== location.href
      || previous.origin !== destination.origin || previous.pathname !== destination.pathname
      || previous.search !== destination.search || document.activeElement !== document.body) return;
    // Browser Back can restore the same selected guide without selecting again.
    // Repair only that empty focus context; any intervening focus retires it.
    const request = pendingReturn = { frame: 0 };
    document.addEventListener('focusin', retireReturn, true);
    request.frame = requestAnimationFrame(() => {
      const eligible = pendingReturn === request && location.href === destination.href
        && document.body.classList.contains('page-route-docs') && root.isConnected
        && root.getClientRects().length && article.isConnected && article.getClientRects().length
        && getComputedStyle(article).visibility === 'visible' && document.activeElement === document.body;
      retireReturn();
      if (eligible) article.focus({ preventScroll: true });
    });
  });
  select(Math.max(0, indexFromHash()), false, false);
}
