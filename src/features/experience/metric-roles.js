// Site-wide colour roles for metric numbers. One meaning, one colour, on every page.
// Only existing colours: the --fv-* tokens and the market-kind colours already used here.
// The mapping is documented in docs/metric-colors.md.

export const METRIC_COLORS = {
  neutral:'var(--metric-neutral-color,var(--fv-text))', info:'var(--fv-info)', success:'var(--fv-success)',
  accent:'var(--fv-accent)', violet:'var(--fv-violet)', danger:'var(--fv-danger)', muted:'var(--fv-text-muted)',
  amount:'var(--metric-neutral-color,var(--fv-warning))',
  cap:'#8fb2f0', liquidity:'#5fd4e8', holders:'#b79cf2', volume:'#f1c873', trades:'#9ad97a', burn:'#f59e6b',
};

// Specific figures whose colour is fixed by id or position.
export const METRIC_ROLE_SELECTORS = [
  ['success', '#coin-price'],
  ['cap', '#coin-strip-market-cap, #coin-market-cap, .home-new-token-market strong, .home-launch-cap strong, .home-featured-stats .is-cap strong'],
  ['liquidity', '#coin-liquidity, .home-launch-liquidity strong'],
  ['holders', '#coin-holder-count, .home-new-token-holders strong, .home-launch-holders strong'],
  ['volume', '#coin-strip-volume, #coin-volume, .home-launch-volume strong'],
  ['trades', '#coin-strip-trades, #coin-trade-count'],
  ['burn', '#coin-strip-burned, #home-kpi-burn'],
  ['success', '#home-kpi-holder-paid, #home-kpi-referrals'],
  ['liquidity', '#home-kpi-buyback, #buyback-route-balance'],
  ['info', '#home-pulse-launches'],
  // Airdrop status tiles match their status dots.
  ['accent', '.ledger-kpis [data-kpi="delivering"] strong'],
  ['info', '.ledger-kpis [data-kpi="awaiting"] strong, .ledger-kpis [data-kpi="all"] strong'],
  ['success', '.ledger-kpis [data-kpi="closed"] strong'],
  // Referral page: each rate level and each summary stat has its own colour.
  ['accent', '#referral-command-center .referral-tier-strip > span:nth-of-type(1) b'],
  ['info', '#referral-command-center .referral-tier-strip > span:nth-of-type(2) b, #referral-active-creators'],
  ['success', '#referral-command-center .referral-tier-strip > span:nth-of-type(3) b, #referral-paid-total'],
  ['violet', '#referral-conversion-rate'],
];

// Label words → role, first match wins. Meaning words come before kind words,
// and "unclaimed" before "claimed".
export const METRIC_ROLE_WORDS = [
  ['accent', /\bunclaimed\b|\bclaimable\b|\bto claim\b|\bready\b|\bavailable\b|\bowed\b|\boutstanding\b/i],
  ['success', /\bpaid\b|\bclaimed\b|\bearned\b|\breceived\b|\bdelivered\b|\bdistributed\b|\bcollected\b|\bpayouts?\b|\bsent\b|\bwon\b|\bsettled\b|\bfinali[sz]ed\b|\bclosed\b|\bcompleted?\b/i],
  ['info', /\bupcoming\b|\bpending\b|\bnext\b|\bscheduled\b|\bqueued\b|\bin progress\b|\bestimated\b|\bexpected\b|\bawaiting\b|\bdelivering\b/i],
  ['burn', /\bburn/i],
  ['cap', /\bmarket cap\b|\bmc\b|\bmcap\b|\bfdv\b/i],
  ['liquidity', /\bliquidity\b/i],
  ['holders', /\bholders?\b/i],
  ['volume', /\bvolume\b|\bvol\b/i],
  ['trades', /\btrades?\b|\btxns?\b/i],
  ['violet', /\brates?\b|\bshare\b|\bpercent|%|\bapr\b|\bapy\b|\bratio\b|\bconversion\b|\bprogress\b|\bsplit\b|\bof supply\b/i],
  ['amount', /\ballocation\b|\bamount\b|\bbalance\b|\bpool\b|\bprize|\breserve|\bfees?\b|\bvalue\b|\bprice\b|\bcost\b|\bsupply\b/i],
  ['info', /\blaunch|\bcoins?\b|\btokens?\b|\bcreators?\b|\bwallets?\b|\brecipients?\b|\breferrals?\b|\binvites?\b|\bmembers?\b|\bparticipants?\b|\bairdrops?\b|\bdrops?\b|\bcalls?\b|\bpositions?\b|\bcount\b|\bwinners?\b|\baccounts?\b|\busers?\b|\btraders?\b|\bclaims?\b|\blevels?\b|\brank\b|\bdays?\b|\bhours?\b/i],
];

const NUMBER = /^[\s+\-−$◎~≈<>]*\d[\d.,]*\s*(%|[KMBT]\b|[A-Za-z][A-Za-z0-9]{1,9})?(\s*[A-Za-z][A-Za-z0-9]{1,9})?\s*$/;
export const isMetricNumber = text => NUMBER.test(String(text).trim());

// Placeholders and unknowns stay muted; signed changes are green/red.
export function metricTone(text, position = 0, trend = '') {
  const value = String(text).trim();
  if (!/\d/.test(value) || /unavailable|checking|pending|loading|none yet|not reported|—/i.test(value)) return 'muted';
  if (trend === 'negative' || /^[−-]\s*[$€£]?\s*\d/.test(value)) return 'danger';
  if (trend === 'positive' || /^\+\s*[$€£]?\s*\d/.test(value)) return 'success';
  return 'neutral';
}

// A figure with no role still gets a colour from what it is: rates violet,
// whole-number counts blue, amounts the soft gold (or the component's own neutral).
export function fallbackRole(text) {
  const value = String(text).trim();
  // The figure's own words first ("MC $18", "Holders 28").
  const words = value.replace(/[\d.,$%<>≥≤~≈+−\-·]/g, ' ').replace(/\s+/g, ' ').trim();
  const own = words.length > 1 ? roleFromLabel(words, value.replace(/[^\d,]/g, '')) : '';
  if (own && own !== 'amount') return own;
  if (/\d\s*%/.test(value)) return 'violet';
  // Whole numbers below 100,000 are counts; larger ones are token amounts.
  if (/^[\d,]+$/.test(value) && Number(value.replace(/,/g, '')) < 100000) return 'info';
  return 'amount';
}

// Count words (and holders, trades) describe whole numbers only; an amount with
// such a label ("Referral bonus 0.2 SOL") is an amount.
const COUNT_ROLES = new Set(['holders', 'trades']);
export function roleFromLabel(label, text = '') {
  const whole = /^[\d,]+$/.test(String(text).trim()) || !String(text).trim();
  const words = String(label).slice(0, 48);
  for (const [index, [role, pattern]] of METRIC_ROLE_WORDS.entries()) {
    if (!pattern.test(words)) continue;
    const countRole = COUNT_ROLES.has(role) || index === METRIC_ROLE_WORDS.length - 1;
    if (countRole && !whole) return /%\s*$/.test(String(text).trim()) ? 'violet' : 'amount';
    return role;
  }
  return '';
}
