import { walletAddressMarkup } from '../../features/shared/wallet-links.js';
import { coinUnavailableMessage } from '../../features/coin/unavailable-message.js';
import { callFigures, callPillMarkup, multipleBadge } from '../../features/callouts/call-share.js';
import { solUsdPrice } from '../../features/shared/token-identity.js';

// Dependencies and mutable application state are read live through appState.
export function createCoinCommunityController(appState) {
  // app-source: 962
  function renderCoinChat(activity){
    const previous = activity.querySelector('#coin-chat-form');
    const draft = previous?.querySelector('#coin-chat-input');
    const focused = draft === document.activeElement;
    const text = draft?.value || '';
    // Newest messages and calls first, right under the composer.
    const messages = appState.visibleCoinChatMessages().slice().sort((a, b) => (Date.parse(b.createdAt) || 0) - (Date.parse(a.createdAt) || 0));
    const rows = messages.length ? messages.map(appState.tokenChatMessageMarkup).join('') : appState.coinChatMessages.length ? '<p role="status">Messages from hidden wallets are hidden on this device.</p>' : appState.tokenChatEmptyMarkup();
    activity.innerHTML = `<div class="coin-chat"><div class="coin-chat-intro"><div><strong>${appState.escapeHtml(appState.coinActivity.symbol || 'Token')} chat</strong><small>Wallet-verified community messages</small></div><span>${messages.length} message${messages.length === 1 ? '' : 's'}</span></div>${appState.tokenChatComposerMarkup('coin-chat')}<div class="coin-chat-messages">${rows}</div></div>`;
    const form = activity.querySelector('#coin-chat-form');
    if (form) {
      form.querySelector('#coin-chat-input').value = text;
      if (focused) form.querySelector('#coin-chat-input').focus({preventScroll:true});
    }
    window.dispatchEvent(new Event('funded:coin-chat-rendered'));
  }
  // app-source-end

  // app-source: 963
  function visibleCoinChatMessages(){
    const hidden = appState.readHiddenChatAuthors(appState.EXPLORE_CLUSTER);
    return appState.coinChatMessages.filter(message => !hidden.has(message.author));
  }
  // app-source-end

  // app-source: 964
  function tokenChatAuthorLabel(author){ return author ? appState.shortAddress(author) : 'Unknown wallet'; }
  // app-source-end

  // app-source: 965
  function tokenChatEmptyMarkup(){
    if (appState.coinChatState.loading) return '<div class="empty-state coin-activity-empty"><strong>Loading chat…</strong><small>Reading wallet-verified messages.</small></div>';
    if (!appState.coinChatState.enabled) return `<div class="empty-state coin-activity-empty"><strong>Chat unavailable</strong><small>${appState.escapeHtml(appState.coinChatState.reason || 'The chat service could not be reached.')}</small></div>`;
    return '';
  }
  // app-source-end

  // app-source: 966
  // Current market cap in SOL for this coin: on-chain value, or the indexed price × supply.
  function currentCoinCapSol(mint, solUsd){
    const onchain = Number(appState.coinSolUsdValues?.marketCap);
    if (Number.isFinite(onchain) && onchain > 0) return onchain;
    const estimate = appState.coinTradeEstimate, supply = appState.coinIndexedSupply;
    const capUsd = estimate?.mint === mint && supply?.mint === mint && estimate.priceUsd > 0 && supply.supply > 0 ? estimate.priceUsd * supply.supply : null;
    return capUsd && solUsd > 0 ? capUsd / solUsd : null;
  }
  function callRow(item){
    if (!item.callout || (!(item.callout.marketCapSol > 0)&&!item.callout.purchase)) return '';
    const solUsd = appState.coinSolUsdPrice || appState.coinTradeEstimate?.solUsd || solUsdPrice();
    const figures = callFigures({ calledCapSol:item.callout.marketCapSol, currentCapSol:currentCoinCapSol(item.mint, solUsd), holdingPercent:item.callout.holdingPercent, solUsd, purchase:item.callout.purchase });
    const badge = multipleBadge(figures.multiple), trend = !Number.isFinite(figures.multiple) ? 'flat' : figures.multiple >= 1.05 ? 'up' : figures.multiple <= 0.95 ? 'down' : 'flat';
    const symbol = appState.coinTradeEstimate?.mint === item.mint ? appState.coinTradeEstimate.symbol : '';
    return `<div class="callout-foot chat-call-foot"><span class="chat-call-tag">📣 Call${badge ? ` <b class="callout-x" data-trend="${trend}">${badge}</b>` : ''}</span>${callPillMarkup({ mint:item.mint, symbol, figures })}</div>`;
  }
  function tokenChatMessageMarkup(item){
      const own = Boolean(appState.connectedWalletAddress && item.author === appState.connectedWalletAddress);
      const deleteBtn = own ? `<button type="button" class="coin-chat-delete" data-chat-delete="${appState.escapeHtml(item.id)}" aria-label="Delete message" title="Delete message">${appState.icon('trash')}</button>` : '';
      // Like: same heart and endpoint as Coin calls.
      const me = appState.connectedWalletAddress, liked = Boolean(me && Array.isArray(item.likedBy) && item.likedBy.includes(me));
      const likeBtn = `<button type="button" class="callout-like coin-chat-like" data-chat-like="${appState.escapeHtml(item.id)}" data-liked="${liked}" aria-pressed="${liked}" aria-label="Like" title="Like">${appState.icon('heart')}<span class="callout-like-count">${Number(item.likeCount) > 0 ? appState.escapeHtml(String(item.likeCount)) : ''}</span></button>`;
      return `<article class="coin-community-message" data-chat-message="${appState.escapeHtml(item.id)}"><div class="coin-community-message-header"><strong>${walletAddressMarkup(item.author,appState.tokenChatAuthorLabel(item.author))}</strong><time>${appState.escapeHtml(new Date(item.createdAt).toLocaleString())}</time>${deleteBtn}</div><p>${appState.escapeHtml(item.text)}</p>${callRow(item)}<div class="coin-chat-actions">${likeBtn}</div></article>`;
    }
  // app-source-end

  // app-source: 967
  function tokenChatComposerMarkup(prefix = 'coin-community'){
    if (!appState.coinChatState.enabled) return '';
    const connected = Boolean(appState.connectedWalletAddress);
    const ready = appState.tokenChatSessionReady();
    const buttonLabel = !connected ? 'Connect wallet' : ready ? 'Post' : 'Sign in & post';
    const hidden = appState.readHiddenChatAuthors(appState.EXPLORE_CLUSTER);
    const unhide = hidden.size ? `<button type="button" data-chat-unhide>Show ${hidden.size} hidden wallet${hidden.size === 1 ? '' : 's'}</button>` : '';
    return `<form class="coin-chat-form coin-community-form" id="${prefix}-form"><label><span class="sr-only">Message</span><input id="${prefix}-input" maxlength="${appState.TOKEN_CHAT_MAX_LENGTH}" autocomplete="off" placeholder="Share a useful observation…" required /></label><button class="primary-button" type="submit">${buttonLabel}</button></form>${unhide ? `<small class="coin-chat-note">${unhide}</small>` : ''}`;
  }
  // app-source-end

  // app-source: 968
  function renderCoinCommunityPanel(){
    const activity = document.querySelector('#coin-activity-list');
    if (activity && document.querySelector('[data-coin-tab="chat"].active')) appState.renderCoinChat(activity);
  }
  // app-source-end

  // app-source: 969
  function ensureCoinCommunityPanel(){
    document.querySelector('#coin-page .coin-community-panel')?.remove();
    appState.ensureCoinChatTab();
  }
  // app-source-end

  // app-source: 970
  async function loadCoinChat(mintAddress, loadId = appState.coinLoadId){
    appState.coinChatMessages = [];
    appState.coinChatState = { loading: true, enabled: false, reason: '' };
    appState.renderCoinCommunityPanel();
    const response = await appState.apiRequest(`/api/tokens/${encodeURIComponent(mintAddress)}/chat`, { signal: AbortSignal.timeout(5000) }).catch(() => ({ available: false, data: null }));
    if (loadId !== appState.coinLoadId) return;
    appState.coinChatMessages = response.available && Array.isArray(response.data?.messages) ? response.data.messages : [];
    appState.coinChatState = { loading: false, enabled: response.available && response.data?.enabled === true, reason: response.data?.reason || (response.available ? '' : 'The chat service is unavailable.') };
    appState.renderCoinCommunityPanel();
    if (document.querySelector('[data-coin-tab="chat"].active')) appState.renderCoinActivityTab();
  }
  // app-source-end

  // app-source: 971
  function ensureCoinChatTab(){
    const trades = document.querySelector('.coin-tabs [data-coin-tab="trades"]');
    if (!trades) return;
    let chat = document.querySelector('.coin-tabs [data-coin-tab="chat"]');
    if (!chat) {
      chat = document.createElement('button');
      chat.type = 'button';
      chat.dataset.coinTab = 'chat';
      chat.textContent = 'Chat';
      chat.setAttribute('role', 'tab');
      chat.setAttribute('aria-selected', 'false');
      chat.setAttribute('aria-controls', 'coin-activity-list');
      chat.tabIndex = -1;
    }
    if (chat.nextElementSibling !== trades && chat.nextElementSibling?.dataset.coinTab !== 'rewards') trades.before(chat);
    // "My rewards" sits beside Chat.
    let rewards = document.querySelector('.coin-tabs [data-coin-tab="rewards"]');
    if (!rewards) {
      rewards = document.createElement('button');
      rewards.type = 'button';
      rewards.dataset.coinTab = 'rewards';
      rewards.textContent = 'My rewards';
      rewards.setAttribute('role', 'tab');
      rewards.setAttribute('aria-selected', 'false');
      rewards.setAttribute('aria-controls', 'coin-activity-list');
      rewards.tabIndex = -1;
    }
    if (chat.nextElementSibling !== rewards) chat.after(rewards);
  }
  // app-source-end

  // app-source: 972
  function ensureCoinPolicyAccordion(){
    const card = document.querySelector('.coin-policy-card');
    if (!card) return;
    card.classList.add('is-compact');
    card.querySelector('#coin-policy-toggle')?.remove();
    card.querySelector('.coin-panel-head')?.remove();
    card.classList.remove('is-expanded');
  }
  // app-source-end

  // app-source: 974
  function ensureCoinTradeFilterPanel(){
    const panel = document.querySelector('#coin-trade-refine');
    if (!panel) return panel;
    const paired = Boolean(appState.coinTradeEstimate?.quoteMint);
    const mode = paired ? 'paired' : 'sol';
    if (panel.dataset.ready === mode) return panel;
    const previous = Object.fromEntries([...panel.querySelectorAll('[data-coin-trade-input]')].map(input => [input.dataset.coinTradeInput, input.value]));
    const range = (label, minKey, maxKey, step = 'any') => `<div class="coin-column-range"><label>Min ${label}<input data-coin-trade-input="${minKey}" type="number" min="0" step="${step}" inputmode="decimal" placeholder="Any" /></label><label>Max ${label}<input data-coin-trade-input="${maxKey}" type="number" min="0" step="${step}" inputmode="decimal" placeholder="Any" /></label></div>`;
    panel.innerHTML = `<div class="coin-column-filter-heading"><strong id="coin-column-filter-title">Filter trades</strong><button type="button" id="coin-trade-clear">Clear all</button></div>
      <div data-coin-filter-panel="date" hidden><div class="coin-column-range"><label>From date<input data-coin-trade-input="dateFrom" type="date" /></label><label>Through date<input data-coin-trade-input="dateTo" type="date" /></label></div></div>
      <div data-coin-filter-panel="type" hidden><label>Trade type<select data-coin-trade-input="side"><option value="all">All trades</option><option value="buy">Buys</option><option value="sell">Sells</option></select></label></div>
      <div data-coin-filter-panel="usd" hidden>${range('USD', 'minUsd', 'maxUsd', '0.01')}</div>
      <div data-coin-filter-panel="token" hidden>${range('tokens', 'minToken', 'maxToken')}</div>
      <div data-coin-filter-panel="sol" hidden>${range(paired ? 'estimated SOL equivalent' : 'SOL', 'minSol', 'maxSol')}</div>
      <div data-coin-filter-panel="price" hidden>${range('USD per token', 'minPrice', 'maxPrice')}</div>
      <div data-coin-filter-panel="txn" hidden><label>Transaction signature<input data-coin-trade-input="signature" type="search" placeholder="Signature or prefix" autocomplete="off" /></label></div>
      <small>Filters and sorting apply to the latest 20 loaded trades. ${paired ? 'SOL values are estimates converted from the paired token; they are not SOL transfers.' : 'USD estimates use the current SOL quote.'}</small>`;
    for (const input of panel.querySelectorAll('[data-coin-trade-input]'))
      if (previous[input.dataset.coinTradeInput] != null) input.value = previous[input.dataset.coinTradeInput];
    panel.dataset.ready = mode;
    return panel;
  }
  // app-source-end

  // app-source: 975
  function coinTradeFilterValues(){
    const values = { side: appState.coinTradeFilter, wallet: document.querySelector('#coin-trade-wallet')?.value || '', decimals: appState.coinMarketActivity.decimals, solUsd: appState.coinSolUsdPrice, sortKey: appState.coinTradeSort.key, sortDirection: appState.coinTradeSort.direction };
    document.querySelectorAll('#coin-trade-refine [data-coin-trade-input]').forEach(input => {
      if (input.dataset.coinTradeInput !== 'side') values[input.dataset.coinTradeInput] = input.value;
    });
    return values;
  }
  // app-source-end

  // app-source: 976
  function updateCoinTradeFilterPanel(){
    const panel = appState.ensureCoinTradeFilterPanel();
    if (!panel) return;
    panel.hidden = !appState.coinTradeOpenFilter;
    panel.querySelectorAll('[data-coin-filter-panel]').forEach(section => { section.hidden = section.dataset.coinFilterPanel !== appState.coinTradeOpenFilter; });
    const title = panel.querySelector('#coin-column-filter-title');
    if (title) title.textContent = `Filter ${appState.coinTradeOpenFilter === 'sol' && appState.coinTradeEstimate?.quoteMint
      ? 'estimated SOL equivalent' : appState.COIN_TRADE_COLUMNS.find(([key]) => key === appState.coinTradeOpenFilter)?.[1] || 'trades'}`;
  }
  // app-source-end

  // app-source: 977
  function renderCoinActivityTab(){
    return appState.renderCoinActivityTabView({ coinMarketActivity: appState.coinMarketActivity, coinActivity: appState.coinActivity, COIN_TRADE_COLUMNS: appState.COIN_TRADE_COLUMNS, coinTradeSort: appState.coinTradeSort, coinTradeFilter: appState.coinTradeFilter, coinTradeOpenFilter: appState.coinTradeOpenFilter, coinSolUsdValues: appState.coinSolUsdValues, coinSolUsdPrice: appState.coinSolUsdPrice, coinTradeEstimate: appState.coinTradeEstimate, connectedWalletAddress: appState.connectedWalletAddress }, { updateCoinTradeFilterPanel: appState.updateCoinTradeFilterPanel, apiRequest: appState.apiRequest, renderCoinChat: appState.renderCoinChat, coinTradeFilterValues: appState.coinTradeFilterValues, getCoinMintAddress: appState.getCoinMintAddress, formatCoinSnapshotUsd: appState.formatCoinSnapshotUsd, formatOnchainAge: appState.formatOnchainAge, formatCoinUsd: appState.formatCoinUsd, exploreExplorer: appState.exploreExplorer, loadVerifiedTokenLogos: appState.loadVerifiedTokenLogos });
  }
  // app-source-end

  // app-source: 978
  function renderOnChainUnavailable(message){
    const displayMessage = coinUnavailableMessage(message);
    appState.coinTradeEstimate = null;
    appState.renderTradeAmountEstimate();
    appState.coinActivity = { status: 'unavailable', message: displayMessage, collections: [], claims: [], accounts: [] };
    appState.coinSummaryLaunch = null;
    appState.coinSummaryLedgerMint = null;
    appState.renderCoinFeeDashboard({ available:false });
    appState.renderCoinAccountDistribution(null);
    appState.coinMarketActivity = { status: 'unavailable', trades: [], coverage: null, decimals: 6 };
    appState.renderCoinPricePath(); appState.renderCoinFlow(NaN, NaN); appState.renderCoinPulse();
    appState.setCoinTabLabels(); appState.renderCoinActivityTab();
    appState.setCoinField('#coin-page-title', 'Token data unavailable');
    appState.setCoinField('#coin-avatar', '?'); appState.setCoinField('#coin-symbol', '—'); appState.setCoinField('#coin-description', displayMessage);

    ['#coin-stage','#coin-fee-owner','#coin-metadata-status','#coin-mint-authority','#coin-freeze-authority'].forEach(selector => appState.setCoinFact(selector, 'Unavailable'));
    appState.setCoinField('#coin-price', '—'); appState.setCoinField('#coin-change', '');
    ['#coin-market-cap','#coin-strip-market-cap','#coin-volume','#coin-liquidity','#coin-holders','#coin-trade-count','#coin-holder-count','#coin-vault-share','#coin-largest-account-share','#coin-top-ten-share','#coin-supply'].forEach(selector => appState.setCoinField(selector, '—'));
    appState.setCoinField('#coin-volume-source', 'RPC trade history unavailable'); appState.setCoinField('#coin-trade-breakdown', 'RPC trade history unavailable'); appState.setCoinField('#coin-accounts-source', 'Largest-account sample unavailable'); appState.setCoinCurveProgress(null);
    appState.setCoinField('#coin-chart-heading', 'Chart unavailable');
    appState.setCoinField('#coin-market-cap-label', 'Estimated market cap'); appState.setCoinField('#coin-market-cap-source', 'Confirmed Solana RPC snapshot');
    appState.setCoinField('#coin-liquidity-label', 'Price');
    const footer = document.querySelector('.chart-footer'); if (footer) footer.innerHTML = '<span>Price history is unavailable</span>';
    const policyEyebrow = document.querySelector('.coin-policy-card .eyebrow'); if (policyEyebrow) policyEyebrow.textContent = 'On-chain account';
    const policyBadge = document.querySelector('.coin-policy-card .data-badge'); if (policyBadge) policyBadge.textContent = 'RPC only';
    const policyTitle = document.querySelector('.coin-policy-card h2'); if (policyTitle) policyTitle.textContent = 'Curve unavailable';
    appState.renderCoinCreatorRoute('');
    const policySplit = document.querySelector('.policy-split'); if (policySplit) policySplit.innerHTML = '<span><b>—</b><small>Curve state</small></span><span><b>—</b><small>Creator</small></span>';
    const policyBar = document.querySelector('.policy-bar'); if (policyBar) { policyBar.style.display = 'block'; policyBar.innerHTML = '<i style="display:block;height:100%;width:100%;background:#667085"></i>'; }
    const policyLink = document.querySelector('.policy-link'); if (policyLink) policyLink.hidden = true;
  }
  // app-source-end

  return { renderCoinChat, visibleCoinChatMessages, tokenChatAuthorLabel, tokenChatEmptyMarkup, tokenChatMessageMarkup, tokenChatComposerMarkup, renderCoinCommunityPanel, ensureCoinCommunityPanel, loadCoinChat, ensureCoinChatTab, ensureCoinPolicyAccordion, ensureCoinTradeFilterPanel, coinTradeFilterValues, updateCoinTradeFilterPanel, renderCoinActivityTab, renderOnChainUnavailable };
}
