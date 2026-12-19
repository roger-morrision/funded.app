import { lamportsToSol } from '../shared/claim-all-loop.js';

// The four reward categories on the Rewards overview. `claim` is the existing claim
// button the card's Claim action presses (its panel keeps the wallet flow), `host` is
// the element that carries data-claiming while that claim runs, and `history` is the
// existing route with the category's full details.
export const CATEGORIES = [
  { key:'creator', name:'Creator fees', desc:'Your saved share of creator fees', claim:'#creator-claim-all',
    host:'#creator-claim-panel', signin:'#creator-claim-panel button', history:'#payments/creator', needs:'wallet' },
  { key:'x', name:'X account rewards', desc:'Rewards linked to your X account', claim:'#x-claim-all',
    host:'#x-claim-all-bar', history:'#payments/x', needs:'x' },
  { key:'holder', name:'Holder rewards', desc:'SOL to coin holders and token airdrops, paid automatically', auto:true,
    history:'#payments/holders', needs:'wallet' },
  { key:'referral', name:'Referral rewards', desc:'From creators and traders you invited', claim:'#referral-panel-claim-all',
    host:'#referral-claim-panel', signin:'#creator-claim-panel button', history:'#payments/referrals', needs:'wallet' },
];

export const STATES = ['unclaimed', 'upcoming', 'claimed'];
export const STATE_LABEL = { unclaimed:'Unclaimed', upcoming:'Upcoming', claimed:'Claimed' };

export const solText = value => `${lamportsToSol(value)} SOL`;

// Known SOL amounts per state; rows without a known amount (lamports null) are left out.
export function categoryTotals(payload) {
  const totals = { unclaimed:0n, upcoming:0n, claimed:0n, unknown:{ unclaimed:0, upcoming:0, claimed:0 } };
  for (const row of payload?.rows || []) {
    if (typeof row.lamports === 'bigint') totals[row.state] += row.lamports;
    else totals.unknown[row.state]++;
  }
  return totals;
}

// Upcoming applies only when something is actually on its way: a known amount, a row
// without an estimate (such as the next holder cycle) or a pair-token amount.
export const hasUpcoming = (totals, tokens = []) => totals.upcoming > 0n || totals.unknown.upcoming > 0 || tokens.length > 0;

// "1.2 SOL + 40 USDC", or the fallback when nothing is known for that state.
export function amountText(lamports, tokens = [], fallback = '0 SOL') {
  const parts = [...(lamports > 0n ? [solText(lamports)] : []), ...tokens];
  return parts.length ? parts.join(' + ') : fallback;
}

const time = row => { const value = Date.parse(row.at || ''); return Number.isFinite(value) ? value : 0; };

// Same coin and state collapse into one line (creator fees list one row per fee collection).
function grouped(rows) {
  const groups = new Map();
  for (const row of rows) {
    const key = `${row.state}:${row.label}:${row.text ? row.text : ''}`;
    const prior = groups.get(key);
    if (!prior) { groups.set(key, { ...row, count:1 }); continue; }
    prior.count++;
    if (typeof prior.lamports === 'bigint' && typeof row.lamports === 'bigint') prior.lamports += row.lamports;
    if (time(row) > time(prior)) prior.at = row.at;
  }
  return [...groups.values()];
}

// A few recent items of each state, unclaimed first, newest first within a state.
export function recentRows(rows = [], limits = { unclaimed:3, upcoming:2, claimed:3 }) {
  const all = grouped(rows);
  return STATES.flatMap(state => all.filter(row => row.state === state)
    .sort((a, b) => time(b) - time(a)).slice(0, limits[state] ?? 3));
}

export function dateText(at) {
  const value = Date.parse(at || '');
  if (!Number.isFinite(value)) return '';
  return new Date(value).toLocaleDateString(undefined, { month:'short', day:'numeric' });
}

export function rowAmount(row) {
  if (row.text) return row.text;
  return typeof row.lamports === 'bigint' ? solText(row.lamports) : 'No estimate';
}

// Sidebar totals across categories. `missing` names categories that are not loaded or
// need a sign-in: their amounts are not in the totals, so the totals are lower bounds.
export function overviewTotals(payloads) {
  const sum = { unclaimed:0n, upcoming:0n, claimed:0n, tokens:{ unclaimed:[], upcoming:[], claimed:[] }, missing:[], anyUpcoming:false };
  for (const category of CATEGORIES) {
    const payload = payloads[category.key];
    if (payload?.status !== 'ready') { sum.missing.push(category.name); continue; }
    const totals = categoryTotals(payload);
    if (hasUpcoming(totals, payload.tokens?.upcoming)) sum.anyUpcoming = true;
    for (const state of STATES) {
      if (category.auto && state === 'unclaimed') continue;
      sum[state] += totals[state];
      sum.tokens[state].push(...(payload.tokens?.[state] || []));
    }
  }
  return sum;
}

// Bar widths: unclaimed (orange) and claimed (green) shares of the category's SOL.
export function barShares(totals, auto = false) {
  const unclaimed = auto ? 0n : totals.unclaimed, whole = unclaimed + totals.claimed;
  if (whole <= 0n) return { unclaimed:0, claimed:0 };
  const share = part => Number((part * 10000n) / whole) / 100;
  return { unclaimed:share(unclaimed), claimed:share(totals.claimed) };
}
