import {PAGE_ROUTE_TARGETS, MERGED_PAGE_ROUTES} from '../page-routes.js';
import { READ_ONLY_PREVIEW, PREVIEW_MESSAGE } from '../../../deployment-mode.js';
import { initializeAppState } from '../runtime.js';

// Startup runs in the order declared in start.js.
export async function initializeNavigation(appState) {
  // app-source: 848
  appState.desktopSidebarToggle?.addEventListener('click', () => {
    appState.setDesktopSidebarCollapsed(!document.documentElement.classList.contains('sidebar-collapsed'));
  });
  // app-source-end

  // app-source: 849
  appState.setDesktopSidebarCollapsed(document.documentElement.classList.contains('sidebar-collapsed'));
  // app-source-end

  const mobileNavigation=window.matchMedia('(max-width: 700px)');
  // CSS can hide the mobile rail and blur its link before the media event fires.
  let mobileFocusOwner=null,sidebarFocusOwner=null;
  document.addEventListener('focusin',event=>{mobileFocusOwner=event.target.closest('.mobile-navigation-links a');sidebarFocusOwner=event.target.closest('#sidebar')?event.target:null;});
  document.addEventListener('pointerdown',event=>{if(!event.target.closest('.mobile-navigation-links a'))mobileFocusOwner=null;if(!event.target.closest('#sidebar'))sidebarFocusOwner=null;});
  appState.setMenuOpen(false);
  mobileNavigation.addEventListener('change', () => {
    const active=document.activeElement;
    const mobileLink=active?.closest('.mobile-navigation-links a')||(active===document.body?mobileFocusOwner:null);
    mobileFocusOwner=null;
    const sidebarOwnedFocus=document.querySelector('#sidebar')?.contains(active)||(active===document.body&&sidebarFocusOwner?.isConnected);sidebarFocusOwner=null;
    appState.setMenuOpen(false,mobileNavigation.matches&&sidebarOwnedFocus);
    if (!mobileNavigation.matches) {
      if (mobileLink) [...document.querySelectorAll('#sidebar .nav-item')].find(link=>link.getAttribute('href')===mobileLink.getAttribute('href'))?.focus();
      else if (active===document.querySelector('#close-menu')||active===document.querySelector('#open-menu')) appState.desktopSidebarToggle?.focus();
    }
  });

  // app-source: 851
  document.querySelector('#open-menu').addEventListener('click', () => appState.setMenuOpen(true));
  // app-source-end

  // app-source: 852
  document.querySelector('#close-menu').addEventListener('click', () => appState.setMenuOpen(false, true));
  // app-source-end

  // app-source: 853
  document.querySelector('#menu-backdrop').addEventListener('click', () => appState.setMenuOpen(false, true));
  // app-source-end

  // app-source: 854
  document.addEventListener('keydown', event => appState.handleMenuKeydown(event));
  // app-source-end

  // app-source: 855
  const pageRouteTargets = PAGE_ROUTE_TARGETS;
  initializeAppState(appState, 'pageRouteTargets', pageRouteTargets);
  // app-source-end

  // app-source: 856
  const mergedPageRoutes = MERGED_PAGE_ROUTES;
  initializeAppState(appState, 'mergedPageRoutes', mergedPageRoutes);
  // app-source-end

  // app-source: 857
  let pageRouteFocusRequested = false;
  initializeAppState(appState, 'pageRouteFocusRequested', pageRouteFocusRequested);
  // app-source-end

  // app-source: 861
  const routeGuideCopy = {
    payments: { group: 'Workspace', state: 'Confirmed payments', description: 'See rewards linked to your wallet and check what is ready to claim.', primary: ['View analytics', '#analytics-detail'], secondary: ['How claims work', '#docs'] },
    'analytics-detail': { headline: 'See how value reaches the community.', group: 'Workspace', state: 'Platform activity', description: 'Track collected fees, reward payments, allocations, and burns.', primary: ['See fee distribution', '#capital-flow'], secondary: ['Explore launches', '#explore'] },
    'my-launches': { group: 'Build', state: 'Your portfolio', description: 'See your launches, market activity, and token actions together.', primary: ['Create a coin', '#launch'], secondary: ['Launch guide', '#docs'] },
    referrals: { headline: 'Grow the community. Earn referral rewards.', group: 'Growth', eyebrow: 'Referral program', state: 'Connect wallet to view payouts', description: 'Invite creators and track rewards from qualifying launches.', primary: ['How rewards work', '#referral-faq'], secondary: ['Explore launches', '#explore'] },
    community: { group: 'Growth', state: 'Account favorites', description: 'Verify the same wallet or sign in with X to sync favorite tokens across devices.', primary: ['Find launches', '#explore'], secondary: ['See airdrops', '#airdrops'] },
    leaderboard: { group: 'Growth', state: 'Confirmed activity', description: 'Explore creator and $RICH burn rankings.', primary: ['Explore launches', '#explore'], secondary: ['View service status', '#docs'] },
    airdrops: { group: 'Growth', state: 'Automatic payouts', description: 'Hold $RICH until migration. Receive tokens automatically.', primary: ['Explore launches', '#explore'], secondary: ['Airdrop guide', '#docs/airdrop-policy'] },
    buybacks: { group: 'Protocol', state: 'Buy and burn', description: 'Buy or burn $RICH and check confirmed transactions.', primary: ['View my projects', '#my-launches'], secondary: ['Read the guide', '#docs'] },
    'capital-flow': { group: 'Protocol', state: 'Published fee policy', description: 'Review fee destinations and the allocation saved for each coin.', primary: ['View payments', '#payments'], secondary: ['Read the policy', '#docs'] },
    docs: { headline: 'Guides for every step.', group: 'Protocol', state: 'Help and guides', description: 'Learn how launches, rewards, and wallet approvals work.', primary: ['Open launch', '#launch'], secondary: ['See fee distribution', '#capital-flow'] },
    privacy: { headline: 'Your keys stay in your wallet.', group: 'Protocol', state: 'Information', description: 'Understand what the browser stores, what the wallet signs, and how to verify a transaction safely.', primary: ['Wallet profile', '#profile'], secondary: ['Back to overview', '#overview'] },
    paid: { group: 'Protocol', state: 'Policy preview', description: 'See how $RICH supports community rewards, referrals, operations, and permanent token burns.', primary: ['See buybacks', '#buybacks'], secondary: ['Read the docs', '#docs'] },
  };
  initializeAppState(appState, 'routeGuideCopy', routeGuideCopy);
  // app-source-end

  // app-source: 864
  document.querySelector('#sidebar').addEventListener('click', event => {
    const link=event.target.closest('a');
    if (!link||!event.currentTarget.contains(link)) return;
    const internal=link.getAttribute('href')?.startsWith('#');
    appState.setMenuOpen(false,!internal);
  });
  // app-source-end

  // app-source: 865
  appState.syncPageRoute();
  // app-source-end

  // app-source: 866
  document.querySelector('.skip-link').addEventListener('click', event => {
    event.preventDefault();
    if (!event.currentTarget.inert) appState.focusCurrentPageContent();
  });
  function requestLinkFocus(link) {
    const href = link.getAttribute('href');
    if (href !== '#launch' && !link.dataset.info) appState.closeDialog('launch-dialog');
    if (!link.dataset.info && href !== '#referral-faq') {
      appState.requestPageRouteFocus();
      if (href === location.hash) requestAnimationFrame(() => {
        if (!appState.pageRouteFocusRequested) return;
        appState.pageRouteFocusRequested = false;
        appState.focusCurrentPageRoute();
      });
    }
  }
  const boundRouteLinks = new WeakSet();
  document.querySelectorAll('a[href^="#"]:not(.skip-link)').forEach(link => {
    boundRouteLinks.add(link);
    link.addEventListener('click', () => requestLinkFocus(link));
  });
  // Preserve existing handlers' ordering while covering later search results.
  document.addEventListener('click', event => {
    const link = event.target.closest('a[href^="#"]:not(.skip-link)');
    if (!link || boundRouteLinks.has(link) || event.defaultPrevented || event.button !== 0 || event.metaKey || event.ctrlKey || event.shiftKey || event.altKey) return;
    requestLinkFocus(link);
  });
  // app-source-end

  // app-source: 867
  let syncedLocation = location.href;
  const syncLocation = () => {
    // A history traversal can change only the pathname. Fragment traversals
    // emit both events, so synchronize each destination once.
    if (location.href === syncedLocation) return;
    for (const dialog of document.querySelectorAll('dialog[open]')) dialog.close();
    if (location.hash !== '#launch') appState.closeDialog('launch-dialog');
    appState.syncPageRoute();
    syncedLocation = location.href;
    if (appState.pageRouteFocusRequested) {
      appState.pageRouteFocusRequested = false;
      requestAnimationFrame(appState.focusCurrentPageRoute);
    }
  };
  window.addEventListener('popstate', syncLocation);
  window.addEventListener('hashchange', syncLocation);
  // app-source-end

  // app-source: 868
  const existingProvider = appState.getProvider();
  initializeAppState(appState, 'existingProvider', existingProvider);
  // app-source-end

  // app-source: 869
  if (appState.APP_MAINNET_READ_ONLY || READ_ONLY_PREVIEW) {
    const banner = document.createElement('div');
    banner.id = 'mainnet-readonly-banner';
    banner.setAttribute('role', 'status');
    banner.textContent = READ_ONLY_PREVIEW ? PREVIEW_MESSAGE : 'Read-only workspace · wallet signing and financial actions disabled';
    document.body.prepend(banner);
    // Clear the visible notice, including wrapped text and when it scrolls away.
    const syncBannerOffset = () => document.documentElement.style.setProperty('--preview-banner-offset', `${Math.max(0, banner.getBoundingClientRect().bottom)}px`);
    syncBannerOffset();
    new ResizeObserver(syncBannerOffset).observe(banner);
    window.addEventListener('scroll', syncBannerOffset, { passive: true });
  } else {
    const phantomAvailableAtStartup = Boolean(appState.phantomProvider());
    if (appState.existingProvider?.isConnected && appState.walletAddress(appState.existingProvider) && !appState.wasWalletManuallyDisconnected()) appState.activateWallet(appState.existingProvider);
    if (!appState.wallet && phantomAvailableAtStartup) await appState.restoreTrustedPhantomWallet();
    if (!appState.wallet) await appState.mobileWallet.restore();
    if (!appState.wallet && !phantomAvailableAtStartup) void appState.restoreTrustedPhantomWallet();
    if (!appState.wallet) await appState.connectDevWallet();
  }
  // app-source-end

  // app-source: 870
  appState.captureAppReferral();
  // app-source-end

  // app-source: 871
  appState.bindAppReferralToWallet();
  // app-source-end

  // app-source: 872
  appState.updateReferralLink();
  // app-source-end

  // app-source: 873
  appState.updateOnboardingProgress();
  // app-source-end

  // app-source: 874
  appState.renderAirdropClaims();
  // app-source-end

  // app-source: 875
  appState.renderCreatorLaunches();
  // app-source-end

  // app-source: 876
  appState.loadVerifiedLaunchPolicies().catch(() => {});
  // app-source-end

  // app-source: 877
  void appState.loadVerifiedBoosts();
  // app-source-end

  // app-source: 878
  appState.createRoutePoller({ run: signal => appState.loadVerifiedLaunchPolicies(signal), active: () => appState.coinRouteRequested() || ['overview', 'explore', 'my-launches', 'payments', 'airdrops', 'community'].includes(appState.requestedPageRoute()), intervalMs: 60_000 });
  // app-source-end

  // app-source: 879
  appState.createRoutePoller({ run: signal => appState.loadVerifiedBoosts(signal), active: () => appState.coinRouteRequested() || ['overview', 'explore', 'list'].includes(appState.requestedPageRoute()), intervalMs: 60_000 });
  // app-source-end

  // app-source: 880
  appState.renderBuybackDashboard();
  // app-source-end

  // app-source: 881
  if (['overview', 'buybacks', 'paid', 'payments'].includes(appState.requestedPageRoute())) void appState.loadBuybackNetworkState();
  // app-source-end

  // app-source: 882
  appState.createRoutePoller({ run: signal => appState.loadBuybackNetworkState(signal), active: () => ['overview', 'buybacks', 'paid', 'payments'].includes(appState.requestedPageRoute()), intervalMs: 60_000 });
  // app-source-end

  // app-source: 883
  if (['overview', 'buybacks', 'paid'].includes(appState.requestedPageRoute())) void appState.refreshFundedBuyRoute();
  // app-source-end

  // app-source: 884
  // Only Launch and the $RICH page show tier prices; other pages skip this slow quote.
  if (['launch', 'paid'].includes(appState.requestedPageRoute())) void appState.refreshLaunchTierPricing();
  // app-source-end

  // app-source: 885
  appState.createRoutePoller({ run: signal => appState.refreshFundedBuyRoute(signal), active: () => !appState.fundedBuyBusy && ['overview', 'buybacks', 'paid'].includes(appState.requestedPageRoute()), intervalMs: 60_000 });
  // app-source-end

  // app-source: 886
  appState.createRoutePoller({ run: () => appState.refreshLaunchTierPricing(), active: () => ['launch', 'paid'].includes(appState.requestedPageRoute()), intervalMs: 60_000 });
  // app-source-end

  // app-source: 887
  appState.renderPublishedFeeRates();
  // app-source-end

  // app-source: 888
  // app-source-end

  // app-source: 889
  // Launch controls stay gated by their verified state while the workspace renders.
  // Revisit a failed check so a temporary service interruption cannot latch the form closed.
  let launchReadinessRequested = false;
  const requestLaunchReadiness = () => {
    if (appState.requestedPageRoute() !== 'launch'
      || (launchReadinessRequested && (appState.feeRouterState?.verified || appState.feeRouterRefreshPromise))) return;
    launchReadinessRequested = true;
    void appState.refreshFeeRouterConfig();
  };
  requestLaunchReadiness();
  window.addEventListener('funded:route-change', requestLaunchReadiness);
  // app-source-end

  // app-source: 890
  appState.renderLaunchBurnSelection();
  // app-source-end

  // app-source: 891
  appState.updateLaunchPreview();
  // app-source-end

  // app-source: 892
  appState.updateCostSummary();
  // app-source-end

  // app-source: 893
  appState.updateLaunchButton();
  // app-source-end

  // app-source: 894
  appState.observeWalletProvider(appState.getProvider());
  // app-source-end

  // app-source: 895
  window.addEventListener('focus', appState.reconcileWalletState);
  // app-source-end

  // app-source: 896
  document.addEventListener('visibilitychange', () => { if (!document.hidden) { appState.reconcileWalletState(); appState.refreshQuoteClocks(); appState.renderPendingLaunchReview(); } });
  // app-source-end

  // app-source: 897
  const simulateButton = document.querySelector('#simulate-button');
  initializeAppState(appState, 'simulateButton', simulateButton);
  // app-source-end

  // app-source: 898
  if (appState.simulateButton && location.hostname !== 'localhost' && location.hostname !== '127.0.0.1') appState.simulateButton.hidden = true;
  // app-source-end

  // app-source: 899
  // Token detail route. Every displayed value comes from Solana RPC or the Pump
  // bonding-curve account. Values that require an off-chain indexer stay explicit.
  const TOKEN_METADATA_PROGRAM_ID = 'metaqbxxUerdq28cj1RbAWkYQm3ybzjb6a8bt518x1s';
  initializeAppState(appState, 'TOKEN_METADATA_PROGRAM_ID', TOKEN_METADATA_PROGRAM_ID);
  // app-source-end

}
