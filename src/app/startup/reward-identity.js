// Startup runs in the order declared in start.js.
export function initializeRewardIdentity(appState) {
  const refreshWalletClaims=()=>{void appState.refreshWalletClaimPanels();};
  window.addEventListener('funded:reward-identity-change',refreshWalletClaims);
  window.addEventListener('funded:wallet-authenticated',refreshWalletClaims);
  refreshWalletClaims();
  // app-source: 1007
  document.querySelector('#x-sign-in')?.addEventListener('click', async event => {
    const button = event.currentTarget;
    if (button.dataset.connected === 'true') { await appState.apiRequest('/api/x/logout', { method: 'POST' }).catch(() => {}); await appState.loadXIdentity(); return; }
    const apiBase = String(import.meta.env.VITE_API_BASE_URL || '').replace(/\/$/, '') || window.location.origin;
    window.location.assign(`${apiBase}/api/x/oauth/start`);
  });
  // app-source-end

  // app-source: 1008
  void appState.loadXIdentity();
  // app-source-end

  // app-source: 1009
  appState.updateClaimBindingReview();
  // app-source-end

  document.querySelector('#sol-claim-submit')?.addEventListener('click', () => {
    void appState.submitV3XClaim();
  });

  // app-source: 1010
  // The Get listed page (and the Solana libraries it uses) starts the first time it is opened.
  let listingStarted = false;
  const startListing = () => {
    if (listingStarted) return;
    listingStarted = true;
    void appState.initPaidListing({ getSolana: appState.getSolana, getConnection: () => appState.connection, getSession: appState.captureWalletSession,
      assertSession: appState.assertWalletSessionCurrent, connectWallet: appState.connectWallet, cluster: appState.APP_CLUSTER,
      fundedMint: appState.PROTOCOL_FUNDED_MINT, mainnetReadOnly: appState.APP_MAINNET_READ_ONLY }).catch(error => console.error('Could not start Get listed:', error));
  };
  if (location.hash === '#list' || location.pathname === '/list') startListing();
  window.addEventListener('funded:route-change', event => { if (event.detail?.route === 'list') startListing(); });
  // app-source-end

}
