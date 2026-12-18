import { isOnCurveAirdrop } from '../../features/rewards/airdrop-discovery-model.js';
import { LEDGER_HEAD, ledgerCounts, ledgerRowMarkup, ledgerTabMatches } from '../../features/rewards/airdrop-ledger-row.js';
// Dependencies and mutable application state are read live through appState.
export function createAirdropDirectoryController(appState) {
  // app-source: 322
  function getAirdropPrograms(){
    return appState.verifiedLaunchPolicies.flatMap(launch => {
      const allocationPercent = Number(launch.communityAirdrop?.allocationPercent);
      const reservedTokens = Number(launch.communityAirdrop?.reservedTokens);
      if (!launch.mint || !Number.isFinite(allocationPercent) || !Number.isSafeInteger(reservedTokens) || reservedTokens <= 0) return [];
      const reserve = appState.verifiedCommunityReserves.get(launch.mint);
      const claimState = appState.airdropClaimState(reserve);
      const reserveStatus = appState.communityReserveStates?.get(launch.mint) || appState.communityReserveStatus;
      const claimVerification = reserveStatus === 'loading' ? 'checking'
        : reserveStatus === 'ready' && reserve?.verified === true ? 'verified' : 'unavailable';
      const market = appState.assets.find(item => item.address === launch.mint);
      const onCurve = isOnCurveAirdrop({ claimPublished: claimState.published }, market);
      const claimActive = claimVerification === 'verified' && claimState.claimActive;
      const claimedTokens = claimState.published && /^\d+$/.test(String(reserve.claimedBaseUnits)) && /^\d+$/.test(String(reserve.totalBaseUnits))
        && BigInt(reserve.totalBaseUnits) > 0n
        ? Number(BigInt(reserve.claimedBaseUnits) * BigInt(reservedTokens) * 1_000_000n / BigInt(reserve.totalBaseUnits)) / 1_000_000 : null;
      const snapshotBasis = claimState.published ? reserve.snapshotBasis || null : null;
      const snapshotLabel = snapshotBasis === 'devnet-qa-cutoff' ? 'Devnet QA cutoff'
        : snapshotBasis === 'pump-migration' ? 'Migration' : 'On-chain snapshot';
      const windowSeconds = Number(reserve?.expiresAt) - Number(reserve?.migrationAt);
      const claimWindowDays = claimState.published && Number.isSafeInteger(windowSeconds)
        && windowSeconds > 0 && windowSeconds % 86_400 === 0 ? windowSeconds / 86_400 : null;
      return [{
        id: launch.mint,
        name: launch.name || 'Solana launch',
        symbol: launch.symbol || 'TOKEN',
        allocationPercent,
        reservedTokens,
        creatorWallet: launch.creatorWallet,
        reserveStatus: reserve?.status || 'unverified',
        vaultInitialized: reserve?.vaultInitialized === true,
        vaultForFunding: reserve?.vault || null,
        claimedTokens,
        eligibleWallets: claimState.published ? reserve.leafCount : null,
        claimedWallets: claimState.published && Number.isSafeInteger(Number(reserve.claimedWalletCount)) && reserve.claimedWalletCount !== null
          ? Number(reserve.claimedWalletCount) : null,
        // Migrated (or curve complete) but the drop has not opened yet.
        preparing: !claimState.published && (reserve?.claimPreparation === 'prepared' || market?.migrated === true || market?.complete === true),
        vaultVerified: reserve?.verified === true && ['funded','drop-active','drop-closed'].includes(reserve.status) && Number(reserve.reservedTokens) === reservedTokens,
        vaultAddress: reserve?.verified === true ? claimState.published ? reserve.drop : reserve.vault : null,
        fundingSignature: reserve?.verified === true ? reserve.fundingSignature : null,
        claimPublished: claimState.published,
        claimVerification,
        marketStageKnown: typeof market?.complete === 'boolean' || market?.migrated === true,
        claimActive,
        migratedAndAirdropped: claimVerification==='verified'&&snapshotBasis==='pump-migration'&&claimedTokens>0,
        snapshotBasis,
        claimWindowDays,
        migrationSlot: claimState.published ? reserve.migrationSlot : null,
        migrationAt: claimState.published && Number.isSafeInteger(Number(reserve.migrationAt)) && Number(reserve.migrationAt) > 0
          ? Number(reserve.migrationAt) : null,
        status: claimState.status,
        statusLabel: onCurve ? `Awaiting verified migration${claimVerification === 'unavailable' ? ' · Airdrop status check unavailable' : claimVerification === 'checking' ? ' · Checking airdrop status…' : ''}`
          : claimVerification === 'verified' ? claimState.label : claimVerification === 'checking' ? 'Checking airdrop status…' : 'Airdrop status check unavailable',
        merkleRoot: claimState.published ? reserve.merkleRoot : null,
        snapshotHash: claimState.published ? reserve.snapshotHash : null,
        deadline: claimState.published && reserve.expiresAt
          ? new Date(reserve.expiresAt * 1000).toLocaleString(undefined, { dateStyle:'medium', timeStyle:'long' })
          : 'After the holder snapshot',
        snapshot: claimVerification !== 'verified' ? '-' : claimState.published ? `${snapshotLabel} slot ${reserve.migrationSlot}` : 'Not taken yet',
        walletAllocation: null,
        onCurve,
      }];
    });
  }
  // app-source-end

  // app-source: 323
  function airdropClaimRate(program){ return program.claimedTokens != null && program.vaultVerified === true && program.reservedTokens ? program.claimedTokens / program.reservedTokens : null; }
  // app-source-end

  // app-source: 324
  function currentCommunityClaimSummary(){
    return appState.communityClaimSummary(appState.verifiedLaunchPolicies, appState.verifiedCommunityReserves, {
      launchesReady: appState.verifiedLaunchPoliciesStatus === 'ready', reservesReady: appState.communityReserveStatus === 'ready',
    });
  }
  // app-source-end

  // app-source: 325
  function renderAirdropSummary(programs){
    const node = document.querySelector('#airdrop-summary-kpis');
    if (!node) return;
    if (appState.verifiedLaunchPoliciesStatus !== 'ready') {
      const note = appState.verifiedLaunchPoliciesStatus === 'loading' ? 'Checking launches…' : 'Launch data unavailable right now';
      node.innerHTML = `<article><span>Indexed launch policies</span><strong>—</strong><small>${note}</small></article><article><span>Policy allocation</span><strong>—</strong><small>${note}</small></article><article><span>Delivered so far</span><strong>—</strong><small>Delivery receipts unavailable</small></article><article><span>Eligible wallets</span><strong>—</strong><small>Eligibility snapshot unavailable</small></article>`;
      return;
    }
    const reserved = programs.reduce((sum, item) => sum + item.reservedTokens, 0);
    const claimSummary = appState.currentCommunityClaimSummary();
    const eligibilityPrograms = programs.filter(item => item.claimPublished && item.eligibleWallets != null);
    const eligible = eligibilityPrograms.length ? eligibilityPrograms.reduce((sum, item) => sum + item.eligibleWallets, 0) : null;
    const fundedCount = programs.filter(item => item.vaultVerified).length;
    const activeCount = programs.filter(item => item.claimActive).length;
    const claimsKnown = appState.communityReserveStatus === 'ready' && programs.every(item => item.claimVerification === 'verified');
    const fundingNote = claimsKnown
      ? `${fundedCount} of ${programs.length} airdrops funded · ${activeCount} ready for delivery`
      : appState.communityReserveStatus === 'loading' ? 'Checking funding' : 'Funding verification unavailable or incomplete';
    node.innerHTML = `<article><span>Indexed allocations</span><strong>${programs.length}</strong><small>${claimsKnown ? `${activeCount} ready for delivery` : '-'}</small></article><article><span>Planned tokens</span><strong>${appState.formatTokenAmount(reserved)}</strong><small>${fundingNote}</small></article><article data-community-claimed><span>Tokens delivered</span><strong>${claimSummary.amount}</strong><span>${appState.communityClaimUnit(claimSummary)}</span><small>${claimSummary.note}</small></article><article><span>Eligible wallets</span><strong>${eligible == null ? '—' : `${eligibilityPrograms.length < programs.length ? '≥' : ''}${appState.formatVerifiedAirdropAmount(eligible)}`}</strong><small>${eligible == null ? '-' : `Eligibility available for ${eligibilityPrograms.length} of ${programs.length} airdrops`}</small></article>`;
  }
  // app-source-end

  // app-source: 329
  function directoryWalletAmount(program){
    if (program.claimVerification === 'checking' || program.claimVerification === 'unavailable') return '-';
    if (!program.claimActive) return program.status === 'closed' ? 'Distribution closed' : 'Awaiting migration';
    if (!appState.connectedWalletAddress) return 'Connect to check';
    const allocation = appState.communityWalletAllocations.get(program.id);
    if (!allocation || allocation.wallet !== appState.connectedWalletAddress || allocation.snapshotHash !== program.snapshotHash)
      return 'Allocation pending';
    if (allocation.status === 'checking') return 'Checking…';
    if (allocation.status === 'claimable') return `${allocation.amount} ${program.symbol}`;
    if (allocation.status === 'claimed') return allocation.amount ? `${allocation.amount} ${program.symbol} · delivered` : 'Delivered';
    if (allocation.status === 'ineligible') return 'No allocation';
    return '-';
  }
  // app-source-end

  // app-source: 330
  function updateDirectoryWalletAmount(session, program, status, amount){
    if (!appState.isWalletSessionCurrent(session)) return false;
    appState.communityWalletAllocations.set(program.id, { wallet: session.address, snapshotHash: program.snapshotHash, status, amount, checkedAt:Date.now() });
    appState.renderAirdropDirectory();
    return true;
  }
  // app-source-end

  // app-source: 331
  let directoryRefreshDeferred=false;
  function renderAirdropDirectory(programs = appState.getAirdropPrograms()){
    const list = document.querySelector('#airdrop-directory');
    if (!list) return;
    const detail=document.querySelector('#airdrop-selected-program');
    // A passive directory reflow above the open detail must not move its
    // keyboard reader. Refresh the cards after focus leaves that detail.
    if(detail&&!detail.hidden&&detail.contains(document.activeElement)){
      if(!directoryRefreshDeferred){
        directoryRefreshDeferred=true;
        detail.addEventListener('focusout',()=>requestAnimationFrame(()=>{
          directoryRefreshDeferred=false;appState.renderAirdropDirectory();
        }),{once:true});
      }
      return;
    }
    const query = document.querySelector('#airdrop-search')?.value.trim().toLowerCase() || '';
    const counts = ledgerCounts(programs);
    const claimsReady = appState.communityReserveStatus === 'ready' && programs.every(item => item.claimVerification === 'verified');
    list.dataset.indexStatus = appState.verifiedLaunchPoliciesStatus;
    list.dataset.claimsStatus = claimsReady ? 'ready' : appState.communityReserveStatus === 'loading' ? 'checking' : 'unavailable';
    list.dataset.stagesStatus = programs.every(item => item.marketStageKnown) ? 'ready' : 'unavailable';
    list.dataset.allCount = String(programs.length);
    list.dataset.curveCount = String(programs.filter(item => item.onCurve).length);
    list.dataset.upcomingCount = String(programs.filter(item => item.status === 'upcoming').length);
    list.dataset.distributedCount = String(programs.filter(item => item.migratedAndAirdropped).length);
    list.dataset.closedCount = String(counts.closed);
    list.dataset.awaitingCount = String(counts.awaiting);
    list.dataset.deliveringCount = String(counts.delivering);
    list.dataset.verifiedCount = String(programs.filter(item => item.claimVerification === 'verified').length);
    // Connected wallet summary: allocations already checked for this wallet.
    const wallet = appState.connectedWalletAddress;
    const mine = wallet ? programs.map(item => [item, appState.communityWalletAllocations.get(item.id)])
      .filter(([item, allocation]) => allocation?.wallet === wallet && allocation.snapshotHash === item.snapshotHash) : [];
    list.dataset.walletReceived = String(mine.filter(([, allocation]) => allocation.status === 'claimed').length);
    list.dataset.walletPending = String(mine.filter(([, allocation]) => allocation.status === 'claimable').length);
    list.dataset.walletChecked = String(mine.filter(([, allocation]) => allocation.status !== 'checking').length);
    const filtered = programs.filter(item => ledgerTabMatches(appState.airdropDirectoryStatus, item) && (!query || `${item.name} ${item.symbol} ${item.id}`.toLowerCase().includes(query)));
    const totalPages = Math.max(1, Math.ceil(filtered.length / appState.AIRDROP_DIRECTORY_PAGE_SIZE));
    appState.airdropDirectoryPage = Math.min(appState.airdropDirectoryPage, totalPages);
    const first = (appState.airdropDirectoryPage - 1) * appState.AIRDROP_DIRECTORY_PAGE_SIZE;
    const selectedPanel = document.querySelector('#airdrop-selected-program');
    const selectedMint = selectedPanel && !selectedPanel.hidden ? selectedPanel.dataset.mint : null;
    // The open detail sits inside the list, under its own row: keep it out of the rebuild.
    if (selectedPanel && list.contains(selectedPanel)) list.after(selectedPanel);
    const active = document.activeElement;
    const focusedMint = active?.matches?.('[data-directory-mint]') && list.contains?.(active)
      ? active.dataset.directoryMint : null;
    const rows = filtered.slice(first, first + appState.AIRDROP_DIRECTORY_PAGE_SIZE).map(program => {
      const walletCheck = appState.communityWalletAllocations.get(program.id);
      const checking = walletCheck?.status === 'checking' && walletCheck.wallet === wallet && walletCheck.snapshotHash === program.snapshotHash;
      const walletLine = wallet && program.claimActive
        ? `<small class="ledger-wallet-line">You: ${appState.escapeHtml(appState.directoryWalletAmount(program))}</small>` : '';
      return ledgerRowMarkup(program, { escapeHtml: appState.escapeHtml, count: appState.formatPolicyTokenCount,
        boostMarkup: appState.exploreBoostAmountMarkup(program.id), selectedMint, checking, walletLine });
    }).join('');
    const emptyText = appState.verifiedLaunchPoliciesStatus !== 'ready' ? '' : query ? 'No airdrops match your search.'
      : { distributed: 'No completed airdrops yet.', closed: 'No closed airdrops yet.', delivering: 'Nothing is being delivered right now.',
        awaiting: 'No airdrops are waiting for migration.', curve: 'No coins on curve yet.' }[appState.airdropDirectoryStatus] || 'No airdrops yet.';
    list.innerHTML = rows ? `${LEDGER_HEAD}${rows}`
      : appState.verifiedLaunchPoliciesStatus === 'ready' ? `<div class="empty-state">${emptyText}</div>`
        : `<div class="ledger-skeleton" aria-label="Loading airdrops">${'<i></i>'.repeat(4)}</div>`;
    const selectedRow = selectedMint && [...list.querySelectorAll('[data-ledger-mint]')].find(row => row.dataset.ledgerMint === selectedMint);
    if (selectedRow) selectedRow.after(selectedPanel);
    if (focusedMint) {
      const replacement = [...list.querySelectorAll('[data-directory-mint]')].find(button =>
        button.dataset.directoryMint === focusedMint && !button.disabled && button.getClientRects().length);
      if (replacement) replacement.focus({ preventScroll: true });
      else {
        const search = document.querySelector('#airdrop-search');
        if (search?.getClientRects().length) search.focus();
      }
    }
    appState.loadVerifiedTokenLogos(list);
    if (appState.connectedWalletAddress
      && appState.requestedPageRoute?.() === 'airdrops' && !document.hidden) {
      for (const program of filtered.slice(first, first + appState.AIRDROP_DIRECTORY_PAGE_SIZE)) {
        if (!program.claimPublished) continue;
        void appState.loadCommunityAllocation(program.id).catch(() => {});
      }
    }
    const pagination = document.querySelector('#airdrop-directory-pagination');
    if (pagination) {
      pagination.hidden = !filtered.length;
      pagination.querySelector('[data-airdrop-page="prev"]').disabled = appState.airdropDirectoryPage <= 1;
      pagination.querySelector('[data-airdrop-page="next"]').disabled = appState.airdropDirectoryPage >= totalPages;
      pagination.querySelector('#airdrop-directory-range').textContent = filtered.length ? `${first + 1}–${Math.min(first + appState.AIRDROP_DIRECTORY_PAGE_SIZE, filtered.length)} of ${filtered.length}` : '0 indexed';
    }
  }
  // app-source-end

  // app-source: 332
  function renderAirdropProgramDetail(program, { preserveStatus = false, open = false } = {}){
    const result = appState.renderAirdropProgramDetailView(program, { connectedWalletAddress: appState.connectedWalletAddress, communityClaimPolicy: appState.communityClaimPolicy, wallet: appState.wallet, APP_EXPLORER_QUERY: appState.APP_EXPLORER_QUERY, preserveStatus, open }, { formatTokenAmount: appState.formatTokenAmount, formatVerifiedAirdropAmount: appState.formatVerifiedAirdropAmount });
    const panel = document.querySelector('#airdrop-selected-program');
    if (!panel || panel.hidden || panel.dataset.mint !== program?.id) return result;
    // Links, addresses, watch and share live in the detail, not in each row.
    let links = panel.querySelector('#airdrop-selected-links');
    if (!links) {
      links = document.createElement('div');
      links.id = 'airdrop-selected-links'; links.className = 'ledger-detail-links';
      links.setAttribute('role', 'group');
      panel.querySelector('.panel-heading')?.after(links);
    }
    if (links.dataset.mint !== program.id) {
      const launchWallet = appState.tokenCardData({ mint: program.id, policy: appState.verifiedLaunchPolicyForMint(program.id) }).launchWallet;
      const copy = (value, kind, label) => value ? `<button type="button" class="token-card-copy-address directory-copy-address" data-copy-address="${appState.escapeHtml(value)}" data-copy-kind="${kind}" aria-label="Copy full ${kind === 'creator' ? 'launch wallet' : 'token'} address" title="${appState.escapeHtml(label)}: ${appState.escapeHtml(value)}">${appState.icon('copy')}<span>${label}</span></button>` : '';
      links.setAttribute('aria-label', `${program.symbol} links and addresses`);
      links.innerHTML = `${appState.exploreSocialLinksMarkup({ address: program.id, symbol: program.symbol })}${copy(program.id, 'token', 'CA')}${copy(launchWallet, 'creator', 'Wallet')}<span class="ledger-detail-actions">${appState.tokenCardWatchMarkup(program.id, program.symbol)}${appState.tokenCardShareMarkup(program.id, program.symbol, program.name)}</span>`;
      links.dataset.mint = program.id;
    }
    if (open) {
      const row = [...document.querySelectorAll('#airdrop-directory [data-ledger-mint]')].find(item => item.dataset.ledgerMint === program.id);
      if (row && row.nextElementSibling !== panel) row.after(panel);
    }
    return result;
  }
  // app-source-end

  return { getAirdropPrograms, airdropClaimRate, currentCommunityClaimSummary, renderAirdropSummary, directoryWalletAmount, updateDirectoryWalletAmount, renderAirdropDirectory, renderAirdropProgramDetail };
}
