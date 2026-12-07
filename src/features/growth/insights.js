// Analytics chart of verified payouts per day, a pinned "your rank" row on the
// leaderboard, and a creator panel on the token page for the coin's creator.
import { el, lamports, sol, getJSON } from './format.js';

const SERIES = [
  ['holders', 'Holder & creator SOL', ['automatic-holder', 'automatic-creator', 'v3-creator-wallet'], 'var(--fv-info, #8fb2f0)'],
  ['bonus', 'Daily bonus', ['daily-bonus'], 'var(--fv-accent, #f4a340)'],
  ['other', 'Other payouts', null, 'var(--fv-text-subtle, #77869b)'],
];

export function dailyPayouts(rows, days = 14, now = Date.now()) {
  const end = Date.UTC(new Date(now).getUTCFullYear(), new Date(now).getUTCMonth(), new Date(now).getUTCDate());
  const buckets = Array.from({ length: days }, (_, i) => ({ day: end - (days - 1 - i) * 86_400_000, holders: 0n, bonus: 0n, other: 0n }));
  const seen = new Set();
  for (const row of Array.isArray(rows) ? rows : []) {
    const amount = lamports(row.actualReceivedLamports), at = Number(row.blockTime) * 1000;
    if (amount == null || !Number.isFinite(at) || !row.signature) continue;
    const key = `${row.signature}:${row.to}`; if (seen.has(key)) continue; seen.add(key);
    const bucket = buckets.find(b => at >= b.day && at < b.day + 86_400_000); if (!bucket) continue;
    const series = SERIES.find(([, , sources]) => sources?.includes(row.source))?.[0] || 'other';
    bucket[series] += amount;
  }
  return buckets;
}

function chartSvg(buckets) {
  const width = 720, height = 220, pad = 28, barGap = 6;
  const totals = buckets.map(b => b.holders + b.bonus + b.other);
  const max = totals.reduce((m, v) => (v > m ? v : m), 0n) || 1n;
  const barWidth = (width - pad * 2) / buckets.length - barGap;
  let bars = '';
  buckets.forEach((bucket, i) => {
    let y = height - pad;
    const x = pad + i * (barWidth + barGap);
    for (const [key, label, , color] of SERIES) {
      const h = Number(bucket[key] * 1000n / max) / 1000 * (height - pad * 2);
      if (h <= 0) continue;
      y -= h;
      bars += `<rect x="${x.toFixed(1)}" y="${y.toFixed(1)}" width="${barWidth.toFixed(1)}" height="${h.toFixed(1)}" rx="3" fill="${color}"><title>${new Date(bucket.day).toISOString().slice(5, 10)} · ${label}: ${sol(bucket[key])}</title></rect>`;
    }
    if (i % 2 === 0) bars += `<text x="${(x + barWidth / 2).toFixed(1)}" y="${height - 8}" text-anchor="middle">${new Date(bucket.day).toISOString().slice(5, 10)}</text>`;
  });
  return `<svg viewBox="0 0 ${width} ${height}" role="img" aria-label="Verified payouts per day, last ${buckets.length} days" class="insights-chart-svg"><line x1="${pad}" y1="${height - pad}" x2="${width - pad}" y2="${height - pad}" />${bars}</svg>`;
}

export function mountPayoutChart(document = globalThis.document) {
  const page = document.getElementById('analytics-detail');
  if (!page) return false;
  // index.html ships the card so the page does not move when it mounts.
  let card = document.getElementById('insights-payout-chart');
  if (card?.dataset.mounted) return true;
  if (!card) {
    card = el(document, 'section', 'insights-chart panel'); card.id = 'insights-payout-chart';
    card.innerHTML = '<header><div><p class="eyebrow">Last 14 days</p><h2>Verified payouts per day</h2></div><ul class="insights-legend"></ul></header><div class="insights-chart-body"></div>';
    const anchor = page.querySelector(':scope > .section-heading');
    if (anchor) anchor.after(card); else page.prepend(card);
  }
  card.dataset.mounted = 'true';
  card.querySelector('.insights-legend').innerHTML = SERIES.map(([, label, , color]) => `<li><i style="background:${color}"></i>${label}</li>`).join('');
  const body = card.querySelector('.insights-chart-body');
  // Every state keeps the same chart frame, so loading, empty and loaded are the same height.
  const show = (buckets, note) => { body.innerHTML = chartSvg(buckets) + `<p class="field-help">${note}</p>`; };
  show(dailyPayouts([]), 'Loading verified payouts…');
  let loaded = false;
  const load = async () => {
    if (loaded || location.hash !== '#analytics-detail') return; loaded = true;
    const history = await getJSON('/api/evidence/payment-history', { timeout: 30000 });
    if (!Array.isArray(history?.verifiedPayouts)) { show(dailyPayouts([]), 'Payout history is unavailable right now.'); loaded = false; return; }
    const buckets = dailyPayouts(history.verifiedPayouts);
    const total = buckets.reduce((sum, b) => sum + b.holders + b.bonus + b.other, 0n);
    show(buckets, total === 0n ? 'No verified payouts in the last 14 days.' : `${sol(total)} verified in the last 14 days. Hover a bar for details.`);
  };
  void load(); globalThis.addEventListener?.('hashchange', load);
  return true;
}

export function mountCreatorPanel(app, document = globalThis.document) {
  const summary = document.getElementById('coin-summary-dashboard');
  if (!summary || document.getElementById('coin-creator-actions')) return Boolean(summary);
  const actions = el(document, 'nav', 'coin-creator-links'); actions.id = 'coin-creator-actions';
  actions.setAttribute('aria-label', 'Creator actions'); actions.hidden = true;
  summary.append(actions);
  const clear = () => { actions.hidden = true; actions.replaceChildren(); };
  globalThis.addEventListener?.('funded:reward-identity-change', clear);
  globalThis.addEventListener?.('funded:coin-facts-loading', clear);
  globalThis.addEventListener?.('funded:coin-facts', event => {
    const { mint, launch, error } = event.detail || {};
    const wallet = app.connectedWalletAddress, creator = launch?.creatorWallet || launch?.feePayer;
    clear();
    if (error || !wallet || !creator || wallet !== creator || mint !== app.getCoinMintAddress?.()) return;
    for (const [label, href] of [['Claim creator fees', '#payments/creator'], ['AI agents & milestones', '#marketing-agency'], ['Invite creators', '#referrals'], ['My projects', '#my-launches']]) {
      const link = el(document, 'a', 'secondary-button', label); link.href = href; actions.append(link);
    }
    actions.hidden = false;
  });
  return true;
}
