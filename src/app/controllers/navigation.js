import {PAGE_ROUTE_TARGETS, MERGED_PAGE_ROUTES, PUBLIC_ROUTE_NAMES, PUBLIC_ROUTE_ALIASES} from '../page-routes.js';
import {routeGroup} from '../route-group.js';
import {legacyStatusRedirect} from '../legacy-status-route.js';
// Dependencies and mutable application state are read live through appState.
export function createNavigationController(appState) {
  let historyRouteLocation = globalThis.location?.href;
  let unknownRouteNotified = '';
  let historyRouteTransition = false;
  const menuBackground = new Map();
  // app-source: 847
  function setDesktopSidebarCollapsed(collapsed){
    const isCollapsed = Boolean(collapsed);
    document.documentElement.classList.toggle('sidebar-collapsed', isCollapsed);
    if (appState.desktopSidebarToggle) {
      appState.desktopSidebarToggle.setAttribute('aria-expanded', String(!isCollapsed));
      appState.desktopSidebarToggle.setAttribute('aria-label', isCollapsed ? 'Expand navigation' : 'Minimize navigation');
      appState.desktopSidebarToggle.title = isCollapsed ? 'Expand navigation' : 'Minimize navigation';
      appState.desktopSidebarToggle.querySelector('span').innerHTML = appState.icon(isCollapsed ? 'chevronRight' : 'chevronLeft');
    }
    try { localStorage.setItem(appState.DESKTOP_SIDEBAR_KEY, String(isCollapsed)); } catch {}
  }
  // app-source-end

  // app-source: 850
  function setMenuOpen(open, restoreFocus = false){
    const sidebar=document.querySelector('#sidebar');
    const opener=document.querySelector('#open-menu');
    const mobile=window.matchMedia('(max-width: 700px)').matches;
    const visible=mobile&&Boolean(open);
    if (visible) {
      for (const element of document.querySelectorAll('#main-content, .skip-link, .mobile-workspace-nav')) {
        if (!menuBackground.has(element)) menuBackground.set(element,element.inert);
        element.inert=true;
      }
    } else {
      for (const [element,inert] of menuBackground) element.inert=inert;
      menuBackground.clear();
    }
    if (!visible&&mobile&&sidebar.contains(document.activeElement)) {
      if (restoreFocus) opener.focus();
      else document.querySelector('#main-content').focus({preventScroll:true});
    }
    sidebar.inert=mobile&&!visible;
    if (sidebar.inert) sidebar.setAttribute('aria-hidden','true');
    else sidebar.removeAttribute('aria-hidden');
    sidebar.classList.toggle('open',visible);
    document.querySelector('#menu-backdrop').hidden=!visible;
    opener.setAttribute('aria-expanded',String(visible));
    document.body.classList.toggle('menu-open',visible);
    if (visible) document.querySelector('#close-menu').focus();
    else if (restoreFocus&&mobile) opener.focus();
  }
  function handleMenuKeydown(event) {
    const sidebar=document.querySelector('#sidebar');
    if (!sidebar?.classList.contains('open')) return;
    if (event.key==='Escape') { event.preventDefault();setMenuOpen(false,true);return; }
    if (event.key!=='Tab') return;
    const controls=[...sidebar.querySelectorAll('a[href],button,[tabindex]'),document.querySelector('#menu-backdrop')]
      .filter(element=>element && !element.disabled && element.tabIndex>=0 && !element.closest('[inert]') && element.getClientRects().length);
    if (!controls.length) return;
    const index=controls.indexOf(document.activeElement);
    if (index<0 || (event.shiftKey && index===0) || (!event.shiftKey && index===controls.length-1)) {
      event.preventDefault();controls[event.shiftKey?controls.length-1:0].focus();
    }
  }
  // app-source-end

  // app-source: 858
  function requestPageRouteFocus(){
    appState.pageRouteFocusRequested = true;
  }
  // app-source-end

  // app-source: 859
  function focusCurrentPageRoute(){
    const explicitRewardHash = location.hash;
    const explicitRewardType = /^#payments\/(history|holders|creator|x|referrals)$/.exec(explicitRewardHash)?.[1];
    if (explicitRewardType) {
      historyRouteTransition = false;
      // Browser traversal restores scroll after the route renderers run.
      // Reveal the explicit destination after that layout, as other aliases do.
      requestAnimationFrame(()=>requestAnimationFrame(()=>{
        if (location.hash !== explicitRewardHash) return;
        const tab = document.getElementById({holders:'rewards-tab-holder',creator:'rewards-tab-creator',x:'rewards-tab-x',referrals:'rewards-tab-referral',history:'rewards-history-tab'}[explicitRewardType]);
        if (tab?.getClientRects().length && tab.getAttribute('aria-selected') === 'true') {
          (tab.closest('#rewards-details') || tab).scrollIntoView({block:'start',behavior:'instant'});
          tab.focus({preventScroll:true});
        }
      }));
      return;
    }
    const route = appState.requestedPageRoute();
    const routeTarget = appState.pageRouteTargets[location.hash.slice(1)] || appState.pageRouteTargets[route];
    const selectors = route === 'overview'
      ? ['.hero-section h1']
      : route === 'launch'
        ? ['#launch-route-title', '#launch-title']
        : ['#route-guide:not([hidden]) #route-guide-title', routeTarget ? `${routeTarget} h1, ${routeTarget} h2` : ''];
    const heading = selectors.filter(Boolean)
      .flatMap(selector => [...document.querySelectorAll(selector)])
      .find(candidate => candidate.getClientRects().length > 0);
    if (!heading) return;
    heading.tabIndex = -1;
    heading.focus({ preventScroll: true });
    const revealHistoryReturn = historyRouteTransition;
    historyRouteTransition = false;
    if (revealHistoryReturn) {
      const destination = location.href;
      requestAnimationFrame(()=>requestAnimationFrame(()=>{
        if (location.href===destination && document.activeElement===heading) heading.scrollIntoView({block:'center',behavior:'instant'});
      }));
    }
  }
  // app-source-end

  function focusCurrentPageContent(){
    const main=document.querySelector('#main-content');
    const preferredSelectors=appState.coinRouteRequested() ? ['#coin-page-title']
      : location.hash.startsWith('#docs/') ? ['#docs-guide-article']
        : appState.requestedPageRoute()==='launch' ? ['#launch-title','#launch-route-title'] : [];
    const preferred=preferredSelectors.map(selector=>document.querySelector(selector))
      .find(node=>node?.getClientRects().length);
    if (preferred) {
      preferred.tabIndex=-1;
      preferred.focus({preventScroll:true});
    } else appState.focusCurrentPageRoute();
    const focused=document.activeElement;
    const target=focused!==document.body&&focused!==document.querySelector('.skip-link')&&focused.getClientRects().length
      ? focused : main;
    if (target===main) main.focus({preventScroll:true});
    const header=document.querySelector('.topbar');
    const fixedHeader=header?.getClientRects().length && ['fixed','sticky'].includes(getComputedStyle(header).position);
    const clearance=fixedHeader ? header.getBoundingClientRect().height : 0;
    const style=getComputedStyle(target);
    const outline=style.outlineStyle==='none' ? 0
      : (parseFloat(style.outlineWidth)||0)+Math.max(0,parseFloat(style.outlineOffset)||0);
    window.scrollTo({top:Math.max(0,scrollY+target.getBoundingClientRect().top-clearance-outline),behavior:'instant'});
  }

  // app-source: 860
  function requestedPageRoute(){
    if (/^\/pilot\/?$/.test(location.pathname) && !location.hash) return 'launch';
    if (/^\/(?:rich|funded)\/?$/.test(location.pathname) && !location.hash) return 'paid';
    if (/^\/list\/?$/.test(location.pathname) && !location.hash) return 'list';
    if (/^\/explore\/?$/.test(location.pathname) && !location.hash) return 'explore';
    const hash = location.hash.replace(/^#/, '');
    if (hash === 'pilot') return 'launch';
    if (hash === 'overview' || hash === '') return 'overview';
    if (hash.startsWith('coin/')) return 'overview';
    if (hash === 'referral-faq') return 'referrals';
    if (hash.startsWith('docs/')) return 'docs';
    if (hash === 'funded-holder-token-rewards' || /^payments\/(history|holders|activity|creator|x|referrals)$/.test(hash)
      || /^(?:payments|rewards)\/activity\/holders$/.test(hash)) return 'payments';
    // Shared links often use the sidebar label instead of the route name.
    const labelRoutes = { ...PUBLIC_ROUTE_ALIASES, 'coin-calls': 'callouts', top300: 'top100', listing: 'list', listings: 'list', 'get-listed': 'list', leaderboards: 'leaderboard', referral: 'referrals', airdrop: 'airdrops', 'daily-bonuses': 'bonuses', analytics: 'analytics-detail', help: 'docs' };
    if (labelRoutes[hash]) return labelRoutes[hash];
    return PAGE_ROUTE_TARGETS[hash] ? MERGED_PAGE_ROUTES[hash] || hash : 'overview';
  }
  // app-source-end

  // app-source: 862
  function normalizeDirectPagePathForHashRoute(){
    if (!location.hash || location.hash.startsWith('#coin/')) return;
    const directPath = location.pathname.startsWith('/token/') || location.pathname.startsWith('/launch/coin/') || location.pathname.startsWith('/wallet/');
    if (directPath) history.replaceState({}, '', `/${location.search}${location.hash}`);
  }
  // app-source-end

  // app-source: 863
  function syncPageRoute(){
    if(location.hash==='#status'||/^\/status\/?$/.test(location.pathname)){
      const destination=legacyStatusRedirect({cluster:appState.APP_CLUSTER,
        adminPagePath:import.meta.env?.VITE_FUNDED_ADMIN_PAGE_PATH});
      if(destination==='/#docs')history.replaceState(history.state,'',destination);
      else{location.replace(destination);return;}
    }
    // Older links use internal route keys; show the page's public name instead.
    const publicName = PUBLIC_ROUTE_NAMES[location.hash.slice(1)];
    if (publicName) history.replaceState(history.state, '', `${location.pathname}${location.search}#${publicName}`);
    // Only actual transitions involving an explicit reward alias request route focus.
    // Same-location data refreshes must preserve a visitor's tab and caret.
    if (location.href !== historyRouteLocation) {
      historyRouteTransition = [new URL(historyRouteLocation).hash, location.hash]
        .some(hash => /^#payments\/(history|holders|creator|x|referrals)$/.test(hash));
      if (historyRouteTransition) appState.requestPageRouteFocus();
    }
    historyRouteLocation = location.href;
    appState.normalizeDirectPagePathForHashRoute();
    const requestedHash = location.hash.replace(/^#/, '');
    const infoRoute = appState.infoDialogRoutes.has(requestedHash) ? requestedHash : '';
    const infoDialog = document.querySelector('#info-dialog');
    if (infoRoute && (!infoDialog.open || infoDialog.dataset.infoKind !== infoRoute)) appState.openInfoDialog(infoRoute, { routeDriven: true });
    else if (!infoRoute && infoDialog.open && infoDialog.dataset.routeDriven === 'true') appState.closeDialog('info-dialog');
    const route = appState.requestedPageRoute();
    document.body.classList.remove('page-route', ...Object.keys(appState.pageRouteTargets).map(key => `page-route-${key}`), 'page-route-overview', 'page-route-coin', 'page-route-wallet');
    document.body.classList.add('page-route', `page-route-${route}`);
    if (requestedHash === 'community') document.body.classList.add('page-route-community');
    if (requestedHash === 'buybacks') document.body.classList.add('page-route-buybacks');
    if (appState.coinRouteRequested()) { document.body.classList.remove('page-route-overview'); document.body.classList.add('page-route-coin'); }
    if (appState.walletRouteRequested()) { document.body.classList.remove('page-route-overview'); document.body.classList.add('page-route-wallet'); }
    if (route === 'explore') document.body.classList.add('explore-route');
    else document.body.classList.remove('explore-route');
    const creatorSupportRoute = requestedHash === 'creators' || /^creator\/\d{1,24}$/.test(requestedHash)
      || (!requestedHash && /^\/creator\/x\/\d{1,24}\/?$/.test(location.pathname));
    const navRoute = creatorSupportRoute ? 'creators' : appState.coinRouteRequested() ? 'explore'
      : appState.walletRouteRequested() || requestedHash === 'creator-settings' ? 'my-launches' : route;
    document.querySelectorAll('.nav-item').forEach(item => {
      const hrefName = item.getAttribute('href')?.replace(/^#/, '');
      const hrefRoute = ['/rich','/funded'].includes(item.getAttribute('href')) ? 'paid' : PUBLIC_ROUTE_ALIASES[hrefName] || hrefName;
      item.classList.toggle('active', hrefRoute === navRoute);
      if (hrefRoute === navRoute) item.setAttribute('aria-current', 'page'); else item.removeAttribute('aria-current');
    });
    let copy = {
      overview: ['Home', 'Your next step on Solana'],
      explore: ['Explore', 'Verified launches and market signals'],
      top100: ['Top 100', 'Token rankings and sponsored boosts'],
      callouts: ['Coin calls', 'Live calls from verified wallets'],
      list: ['Get listed', 'Listing status and token mint check'],
      payments: ['Rewards', 'Eligibility, payments and claims'],
      'analytics-detail': ['Analytics', 'Indexed platform activity'],
      launch: ['Create a coin', 'Create and review a Devnet coin'],
      'my-launches': ['Portfolio', 'Holdings, activity and projects'],
      referrals: ['Referrals', 'Track qualified growth'],
      community: ['Favorites', 'Favorites and verified signals'],
      leaderboard: ['Leaderboard', 'Ranked community contribution'],
      airdrops: ['Airdrops', 'Automatic token payouts'],
      buybacks: ['Burn $RICH', 'Supply reduction and burn receipts'],
      'capital-flow': ['Fee distribution', 'Follow the published allocation'],
      bonuses: ['Daily bonuses', 'Payout history and all-time recipients'],
      'marketing-agency': ['AI Marketing', 'Launch teams, budgets and milestone actions'],
      docs: ['Docs', 'Guides, safety, and disclosures'],
      support: ['Contact support', 'Questions and replies from the team'],
      profile: ['Profile', 'Wallet and signing safety'],
      privacy: ['Privacy', 'Wallet and browser data'],
      paid: ['$RICH', 'Token policy and availability'],
      status: ['Service status', 'Live service checks'],
    }[route] || ['Overview', 'Verified activity and next steps'];
    if (appState.coinRouteRequested()) copy = ['Token', 'Market activity and trade'];
    if (appState.walletRouteRequested()) {
      copy = ['Wallet', 'Balances and confirmed activity'];
      // Name the tab now; the workspace module that owns titles can load a few seconds later.
      document.title = 'Wallet · richpad.fun';
    }
    if (requestedHash === 'community') copy = ['Favorites', 'Favorite tokens and followed wallets'];
    if (requestedHash === 'capital-flow') copy = ['Fee distribution', 'Published fee allocation'];
    if (requestedHash === 'buybacks') copy = ['Burn $RICH', '$RICH actions and receipts'];
    const routeContext = document.querySelector('#route-context');
    if (routeContext) {
      const label = routeContext.querySelector('[data-route-label]');
      const description = routeContext.querySelector('[data-route-description]');
      if (label) label.textContent = copy[0];
      if (description) description.textContent = appState.coinRouteRequested() ? routeGroup('coin') : appState.walletRouteRequested() ? routeGroup('wallet') : routeGroup(requestedHash || route);
    }
    const guide = appState.routeGuideCopy[route];
    const routeGuide = document.querySelector('#route-guide');
    routeGuide.hidden = !guide || /^payments\/(history|holders|creator|x|referrals)$/.test(requestedHash);
    if (guide) {
      // The top bar already names the sidebar section, so the hero label names this page's topic.
      // The top bar already names the sidebar section, so the hero label names this page's topic.
      document.querySelector('#route-guide-group').textContent = guide.eyebrow || guide.state;
      document.querySelector('#route-guide-state').textContent = route === 'referrals' ? document.documentElement.dataset.referralStatus || (appState.connectedWalletAddress ? 'Verify wallet' : 'Connect wallet') : guide.state;
      document.querySelector('#route-guide-title').textContent = guide.headline || copy[0];
      document.querySelector('#route-guide-description').textContent = guide.description;
      for (const [id, action] of [['#route-guide-primary', guide.primary], ['#route-guide-secondary', guide.secondary]]) {
        const link = document.querySelector(id);
        link.href = action[1];
        link.firstChild.textContent = action[0] + ' ';
      }
    }
    if (route === 'buybacks' || route === 'paid' || (route === 'airdrops' && appState.connectedWalletAddress)) void appState.loadFundedBurnState();
    if (route !== 'overview' && requestedHash !== 'referral-faq') window.scrollTo({ top: 0, behavior: 'auto' });
    // Mistyped or outdated shared links fall back to Home; say so once per link.
    const unknownHash = route === 'overview' && requestedHash && requestedHash !== 'overview' && !requestedHash.startsWith('coin/')
      && !infoRoute && !creatorSupportRoute && requestedHash !== 'creator-settings' && !document.getElementById(requestedHash);
    if (unknownHash && location.href !== unknownRouteNotified) {
      unknownRouteNotified = location.href;
      appState.showToast?.('Page not found. Showing Home instead.');
    }
    window.dispatchEvent(new CustomEvent('funded:route-change', {detail: {route}}));
  }
  // app-source-end

  return { setDesktopSidebarCollapsed, setMenuOpen, handleMenuKeydown, requestPageRouteFocus, focusCurrentPageRoute, focusCurrentPageContent, requestedPageRoute, normalizeDirectPagePathForHashRoute, syncPageRoute };
}
