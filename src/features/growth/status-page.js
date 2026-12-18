// Public status page (#status): is each service answering, and when did it last work?
// Reads only public endpoints; a failed read shows "Unavailable", never a guess.
import { el, getJSON } from './format.js';

const ago = iso => {
  const t = Date.parse(iso || ''); if (!Number.isFinite(t)) return 'time unavailable';
  const s = Math.max(0, Math.round((Date.now() - t) / 1000));
  return s < 90 ? `${s}s ago` : s < 5400 ? `${Math.round(s / 60)} min ago` : s < 172800 ? `${Math.round(s / 3600)} h ago` : `${Math.round(s / 86400)} days ago`;
};

export async function readStatus(read = getJSON) {
  const [status, indexer, buyback, bonus, analytics] = await Promise.all([
    read('/api/status'), read('/api/indexer/status'), read('/api/buyback/status'),
    read('/api/daily-bonus/dashboard?category=all&page=1'), read('/api/analytics/summary'),
  ]);
  const check = id => status?.checks?.find(row => row.id === id)?.status;
  // A re-read of finalized proofs (pending with a verified last result, or a slow pass that timed out) is not a failure.
  const proofs = status?.settlementEvidence, recheck = proofs?.status === 'pending' || proofs?.reason === 'verification-timeout';
  // common-usd-v2 scores in USD at payout time, so its pool never reads "verified"; the payout worker is the health signal.
  const bonusOk = bonus?.scoringBasis === 'common-usd-v2' ? bonus.worker?.status === 'active' && !bonus.worker.failures?.length
    : bonus?.pool?.status === 'verified';
  return [
    ['App & database', check('storage') === 'operational' ? 'ok' : status ? 'down' : 'unknown', status ? `Build ${String(status.build || '').slice(0, 8) || 'unknown'} · checked ${ago(status.observedAt)}` : 'Status unavailable'],
    ['Solana network', check('network') === 'operational' ? 'ok' : check('network') === 'wrong-network' ? 'down' : 'unknown', status ? `Cluster ${status.cluster}` : 'Status unavailable'],
    ['Fee settlement proofs', status?.settlementVerified || proofs?.lastVerified?.verified ? 'ok' : recheck ? 'checking' : status ? 'degraded' : 'unknown',
      status?.settlementVerified ? 'All recorded settlements verified' : proofs?.lastVerified?.verified ? 'All recorded settlements verified · rechecking'
        : recheck ? 'Reading finalized settlement proofs' : 'Verification incomplete or unavailable'],
    ['Launch indexer', indexer?.status === 'ready' ? 'ok' : indexer ? 'degraded' : 'unknown', indexer ? `${indexer.indexedLaunches ?? 0} launches · newest ${ago(indexer.lastIndexedAt)}` : 'Status unavailable'],
    ['Buyback data', !buyback ? 'unknown' : buyback.dashboard?.status === 'verified' ? 'ok' : buyback.refreshing ? 'checking' : 'degraded',
      buyback?.dashboard?.status === 'verified' ? 'Custody verified; execution still depends on collected fees reaching the payout worker' : 'Custody verification pending or unavailable'],
    ['Daily bonus data', !bonus ? 'unknown' : !bonusOk || bonus.unavailableReceipts !== 0 || bonus.unavailableSnapshots !== 0 ? 'degraded' : 'ok',
      bonus?.serverTime ? `${bonus.snapshots ?? 0} snapshots recorded; payments depend on funding and verified eligibility` : 'Status unavailable'],
    ['Analytics data', !analytics ? 'unknown' : Number.isFinite(Date.parse(analytics.freshness)) ? 'ok' : 'degraded',
      analytics?.freshness ? `Evidence updated ${ago(analytics.freshness)}` : 'Evidence freshness unavailable'],
  ];
}

export function mountStatusPage(document = globalThis.document) {
  const main = document.getElementById('main-content');
  if (!main || document.getElementById('status')) return Boolean(main);
  const page = el(document, 'section', 'section-block status-page'); page.id = 'status';
  page.setAttribute('aria-labelledby', 'status-title');
  page.innerHTML = '<div class="section-heading"><div><p class="eyebrow">Service status</p><h1 id="status-title">Service and data checks</h1><p>Checks of storage, network and public evidence. These checks do not confirm that a payout has executed. Refreshes every minute.</p></div><button type="button" class="secondary-button" data-status-refresh>Refresh</button></div><p class="status-overall" data-status-overall role="status">Checking…</p><ul class="status-list" data-status-list></ul>';
  const footer = main.querySelector(':scope > .site-footer');
  if (footer) footer.before(page); else main.append(page);
  const list = page.querySelector('[data-status-list]'), overall = page.querySelector('[data-status-overall]');
  let busy = false, retryTimer, quickReads = 0;
  async function refresh() {
    if (busy || location.hash !== '#status') return; busy = true;
    const rows = await readStatus(); busy = false;
    const bad = rows.filter(([, state]) => state !== 'ok').length;
    overall.dataset.state = bad === 0 ? 'ok' : rows.some(([, s]) => s === 'down') ? 'down' : 'degraded';
    overall.textContent = bad === 0 ? 'All listed checks passed' : `${bad} of ${rows.length} checks need attention`;
    list.replaceChildren(...rows.map(([name, state, detail]) => {
      const item = el(document, 'li'); item.dataset.state = state;
      item.append(el(document, 'span', 'status-dot'), el(document, 'strong', null, name), el(document, 'small', null, detail),
        el(document, 'b', null, { ok: 'Operational', checking: 'Checking', degraded: 'Degraded', down: 'Down', unknown: 'Unavailable' }[state]));
      return item;
    }));
    if (rows.some(([, state]) => state === 'checking') && quickReads++ < 6) retryTimer = setTimeout(() => void refresh(), 3000);
  }
  function restart() { clearTimeout(retryTimer); quickReads = 0; void refresh(); }
  page.querySelector('[data-status-refresh]').addEventListener('click', restart);
  globalThis.addEventListener?.('hashchange', restart);
  globalThis.setInterval?.(() => { if (!document.hidden) restart(); }, 60_000);
  void refresh();
  return true;
}
