// Ledger rows for the public $RICH holder airdrop directory (#airdrops).
// Pure markup helpers: the controller owns data, wallet state and events.

export const LEDGER_TABS = Object.freeze(['all', 'awaiting', 'delivering', 'closed']);
// Older filters stay reachable through the same status event.
const LEGACY_TABS = Object.freeze(['curve', 'distributed']);
export const isLedgerTab = value => LEDGER_TABS.includes(value) || LEGACY_TABS.includes(value);

export function ledgerTabMatches(tab, program) {
  if (tab === 'all') return true;
  // Rows whose status could not be verified only appear under All.
  if (tab === 'awaiting') return program.status === 'upcoming' && program.claimVerification === 'verified';
  if (tab === 'delivering') return program.claimActive === true;
  if (tab === 'closed') return program.status === 'closed';
  if (tab === 'curve') return program.onCurve === true;
  if (tab === 'distributed') return program.migratedAndAirdropped === true;
  return false;
}

// One short status per row. Unknown data reads as neutral, never as an alarm.
export function ledgerStatus(program) {
  if (program.claimVerification === 'checking') return { tone: 'checking', label: 'Checking…' };
  if (program.claimVerification === 'unavailable') return { tone: 'checking', label: 'Status pending' };
  if (program.status === 'closed') {
    return program.claimedTokens > 0 ? { tone: 'delivered', label: 'Delivered' }
      : { tone: 'undelivered', label: 'Closed · undelivered' };
  }
  if (program.claimActive) return { tone: 'delivering', label: 'Delivering' };
  if (program.preparing) return { tone: 'preparing', label: 'Preparing' };
  return { tone: 'awaiting', label: 'Awaiting migration' };
}

export function ledgerCounts(programs) {
  return {
    all: programs.length,
    awaiting: programs.filter(item => ledgerTabMatches('awaiting', item)).length,
    delivering: programs.filter(item => ledgerTabMatches('delivering', item)).length,
    closed: programs.filter(item => ledgerTabMatches('closed', item)).length,
  };
}

export const ledgerDate = (ms, withYear = true) => new Date(ms).toLocaleDateString('en-US',
  withYear ? { month: 'short', day: 'numeric', year: 'numeric', timeZone: 'UTC' } : { month: 'short', day: 'numeric', timeZone: 'UTC' });

// Delivered share in percent, or null when no verified receipts exist yet.
export function ledgerDeliveredPercent(program) {
  if (!program.claimPublished || program.claimedTokens == null || !(program.reservedTokens > 0)) return null;
  return Math.max(0, Math.min(100, program.claimedTokens / program.reservedTokens * 100));
}

const percentText = value => value >= 99.95 ? '100%' : value > 0 && value < 0.1 ? '<0.1%' : `${value.toFixed(1).replace(/\.0$/, '')}%`;

export function ledgerRowMarkup(program, view) {
  const { escapeHtml, count, boostMarkup = '', selectedMint = null, checking = false, walletLine = '' } = view;
  const mint = escapeHtml(program.id);
  const symbol = escapeHtml(program.symbol);
  const href = `/token/${encodeURIComponent(program.id)}`;
  const status = ledgerStatus(program);
  const known = program.claimVerification === 'verified';
  const delivered = ledgerDeliveredPercent(program);
  const eligible = program.eligibleWallets;
  const deliveredWallets = Number.isSafeInteger(program.claimedWallets) && Number.isSafeInteger(eligible)
    ? `${count(program.claimedWallets)} / ${count(eligible)} wallets` : Number.isSafeInteger(eligible) ? `${count(eligible)} wallets` : '';
  const migrated = !known ? '—' : program.migrationAt ? ledgerDate(program.migrationAt * 1000) : program.preparing ? 'Migrated' : 'Not yet';
  const share = Number.isFinite(program.allocationPercent) ? `${program.allocationPercent}% of supply` : 'Share pending';
  const deliveredCell = delivered == null
    ? `<span class="ledger-muted">${known && program.claimActive ? 'Awaiting receipts' : '—'}</span>`
    : `<span class="ledger-num">${percentText(delivered)}</span>${deliveredWallets ? `<small>${deliveredWallets}</small>` : ''}<i class="ledger-bar" aria-hidden="true"><b style="width:${delivered.toFixed(2)}%"></b></i>`;
  const phoneMeta = [Number.isSafeInteger(eligible) ? `${count(eligible)} wallets` : null,
    program.migrationAt ? ledgerDate(program.migrationAt * 1000, false) : null].filter(Boolean).join(' · ');
  return `<article class="ledger-row" data-tone="${status.tone}" data-ledger-mint="${mint}" data-logo-mint="${mint}"${delivered == null ? '' : ` style="--done:${delivered.toFixed(2)}%"`}>
    <div class="ledger-cell ledger-token"><a class="airdrop-token-logo-link" href="${href}" tabindex="-1" aria-hidden="true"><span class="claim-token-mark" aria-hidden="true">${escapeHtml(program.symbol.slice(0, 2).toUpperCase())}</span></a><span class="ledger-identity"><span class="ledger-symbol"><a class="airdrop-token-symbol-link" href="${href}" title="Open ${symbol} token page">${symbol}</a>${boostMarkup}</span><a class="ledger-name" href="${href}">${escapeHtml(program.name)}</a></span></div>
    <div class="ledger-cell ledger-status"><span class="ledger-pill" data-inline-status>${status.label}</span>${walletLine}</div>
    <div class="ledger-cell ledger-allocation"><span class="ledger-label">Allocation</span><span class="ledger-num">${count(program.reservedTokens)}</span><small>${share}</small></div>
    <div class="ledger-cell ledger-wallets"><span class="ledger-label">Wallets</span><span class="ledger-num">${Number.isSafeInteger(eligible) ? count(eligible) : '—'}</span></div>
    <div class="ledger-cell ledger-delivered"><span class="ledger-label">Delivered</span>${deliveredCell}</div>
    <div class="ledger-cell ledger-migrated"><span class="ledger-label">Migrated</span><span>${migrated}</span></div>
    <div class="ledger-cell ledger-phone-meta" aria-hidden="true"><span>${delivered == null ? `${count(program.reservedTokens)} tokens` : `Delivered ${percentText(delivered)}`}</span><span>${phoneMeta}</span></div>
    <div class="ledger-cell ledger-action"><button type="button" class="secondary-button directory-claim" data-directory-mint="${mint}" aria-controls="airdrop-selected-program" aria-expanded="${selectedMint === program.id}" aria-label="View ${symbol} airdrop" ${checking ? 'disabled' : ''}>View</button></div>
  </article>`;
}

export const LEDGER_HEAD = '<div class="ledger-head" aria-hidden="true"><span>Token</span><span>Status</span><span>Allocation</span><span>Wallets</span><span>Delivered</span><span>Migrated</span><span></span></div>';
