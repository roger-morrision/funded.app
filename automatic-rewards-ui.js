import { updateCompactTokenLink } from './src/features/shared/compact-token.js';
import { publicReadFetch as fetch } from './src/lib/public-read-fetch.js';
import { loadTokenArtwork } from './src/features/shared/token-artwork.js';
import { automaticRewardsRouteVisible } from './src/features/rewards/route-visibility.js';
import { renderHomeRewardCards as renderHomeRewardCardsView } from './src/features/rewards/airdrop-cards-view.js';
import { renderSimpleRewardCards as renderSimpleRewardCardsView } from './src/features/rewards/sol-cards-view.js';
import { formatTokens, utcMoment } from './src/features/rewards/card-format.js';
import { airdropDirectoryStatus } from './src/features/rewards/directory-status.js';
import { distributionClock, countdownText, selectDisplaySchedule } from './automatic-rewards.js';
import { EXPLORE_CLUSTER } from './app-config.js';
import { verifiedCurveProgress } from './verified-curve-state.js';
import {isDevnetImageUri} from './devnet-metadata.js';

import './automatic-rewards.css';

const panels = document.querySelectorAll('[data-automatic-rewards]');
const fundedDirectory = panel => panel.querySelector('#funded-holder-token-rewards') || document.getElementById('funded-holder-token-rewards');
let fundedFetchRevision = 0;
const homeHero = document.querySelector('.hero-section');
const homeSpotlight = homeHero ? document.createElement('div') : null;
if (homeSpotlight) {
  homeSpotlight.className = 'home-rewards-stack';
  homeSpotlight.innerHTML = `<section class="home-rewards-spotlight" aria-labelledby="home-funded-rewards-title" data-home-reward-section="funded"><header class="home-rewards-heading"><h2 id="home-funded-rewards-title">$RICH holders</h2><a href="#airdrops">Explore Airdrops →</a></header><div class="home-rewards-grid" data-home-reward-grid="funded" role="region" aria-label="$RICH holder airdrops" tabindex="0"><p class="home-rewards-empty">Checking token airdrops…</p></div></section><section class="home-rewards-spotlight home-rewards-spotlight-coin" aria-labelledby="home-coin-rewards-title" data-home-reward-section="coin"><header class="home-rewards-heading"><h2 id="home-coin-rewards-title">Coin holders</h2><a href="#payments">Explore Rewards →</a></header><div class="home-rewards-grid" data-home-reward-grid="coin" role="region" aria-label="Coin holder SOL rewards" tabindex="0"><p class="home-rewards-empty">Checking coin rewards…</p></div></section><section class="home-rewards-spotlight home-rewards-spotlight-x" aria-labelledby="home-x-rewards-title" data-home-reward-section="x"><header class="home-rewards-heading"><h2 id="home-x-rewards-title">X accounts</h2><a href="#payments">Explore X rewards →</a></header><div class="home-rewards-grid" data-home-reward-grid="x" role="region" aria-label="X account rewards" tabindex="0"><p class="home-rewards-empty">Checking X reward routes…</p></div></section>`;
  homeHero.after(homeSpotlight);
}
let homeVerifiedLaunches = [];
let homeLaunchPolicyStatus = 'loading';
let policyFetchRevision = 0;
let homeFundedTokens = [];
let homeReserves = null;
let homeReceiverEstimate = null;
let homeXRouteReady = false;
let homePaidSummary = null;

function renderHomeRewardCards() {
  return renderHomeRewardCardsView({ homeSpotlight, homeFundedTokens, homeReserves, homeVerifiedLaunches, offset, homeLaunchPolicyStatus, homeReceiverEstimate, EXPLORE_CLUSTER }, { renderSimpleRewardCards, loadFundedTokenLogo, renderHomeClocks });
}
function renderSimpleRewardCards(kind) {
  return renderSimpleRewardCardsView(kind, { homeSpotlight, homeVerifiedLaunches, homeLaunchPolicyStatus, homePaidSummary, scheduleRows, offset, homeXRouteReady }, { loadFundedTokenLogo });
}
let launchNames = new Map();
function loadFundedTokenLogo(avatar, launch) {
  const mint = String(launch?.mint || '');
  if (!/^[1-9A-HJ-NP-Za-km-z]{32,44}$/.test(mint)
    || !isDevnetImageUri(launch.imageUri, mint)) return;
  loadTokenArtwork(avatar, mint, launch.imageUri);
}
for (const panel of panels) {
  panel.innerHTML = `<div class="auto-rewards-heading"><div><p class="eyebrow">REWARD TIMING</p><h2>When rewards arrive</h2><p class="auto-rewards-intro">See the next recorded holder cycle and how $RICH token airdrops work.</p></div><span class="preview-chip">Checking service…</span></div>
    <div class="auto-rewards-grid">
      <article class="auto-reward-card"><div class="auto-reward-card-top"><span class="auto-reward-icon" aria-hidden="true">◎</span><span class="auto-reward-type">COIN HOLDERS</span></div><h3>SOL holder rewards</h3><p>Hold a coin with holder rewards enabled. Eligible wallets receive SOL automatically after a verified cutoff.</p><div class="auto-schedule"><span class="auto-schedule-label" data-clock-label>Checking schedule…</span><strong class="auto-countdown" data-clock>—</strong><a data-clock-coin hidden></a><div class="auto-schedule-dates" data-clock-dates hidden><span>Holdings cutoff <strong data-clock-cutoff>—</strong></span><span>Target payout <strong data-clock-payout>—</strong></span></div></div><small>Minimum payout and timing depend on the coin's verified reward policy.</small></article>
      <article class="auto-reward-card"><div class="auto-reward-card-top"><span class="auto-reward-icon" aria-hidden="true">✦</span><span class="auto-reward-type">$RICH HOLDERS</span></div><h3>New coin tokens</h3><p>Published policies target $RICH holders at each launch’s migration snapshot. Vault funding, snapshot eligibility, and claim availability are verified separately.</p><div class="auto-airdrop-note"><strong>Timing depends on each launch</strong><span>There is no fixed airdrop date before migration.</span></div><a class="auto-reward-link" href="#funded-holder-token-rewards">Explore reward tokens <span aria-hidden="true">→</span></a></article>
    </div><p class="auto-rewards-fineprint">A recorded time is a target, not a confirmed payment. Eligibility and funding are checked for each cycle.</p><section class="personal-rewards" data-personal-rewards hidden aria-label="Your creator and X rewards"><article class="personal-reward-card" data-creator-rewards hidden><div class="personal-reward-heading"><span class="auto-reward-type">Creator rewards</span><strong data-creator-identity></strong></div><div class="personal-reward-values"><div><small>Unclaimed</small><strong data-creator-unclaimed>—</strong></div><div><small>Claimed</small><strong data-creator-claimed>—</strong></div></div><p data-creator-note>Checking verified creator fees…</p></article><article class="personal-reward-card" data-x-rewards hidden><div class="personal-reward-heading"><span class="auto-reward-type">X rewards</span><strong data-x-identity></strong></div><div class="personal-reward-values"><div><small>Unclaimed</small><strong data-x-unclaimed>—</strong></div><div><small>Claimed</small><strong data-x-claimed>—</strong></div></div><p data-x-note>Checking rewards for your X account…</p><a href="#payments">View X rewards →</a></article></section><section class="funded-holder-token-rewards" id="funded-holder-token-rewards" aria-labelledby="funded-holder-token-rewards-title"><header><div><span class="auto-reward-type">$RICH holder allocations</span><h3 id="funded-holder-token-rewards-title">Tokens rewarding $RICH holders</h3><p>Published token allocations for the migration snapshot.</p></div><strong data-funded-token-count>Checking launches…</strong></header><ul data-funded-token-list aria-live="polite"><li class="funded-token-empty">Checking verified launches…</li></ul><small>These are policy allocations. Check Airdrops for verified vault funding and claim availability.</small></section><p class="auto-reward-status" data-auto-status role="status">Checking distribution availability…</p>`;
  panel.querySelector('.auto-rewards-heading').after(panel.querySelector('[data-auto-status]'));
}
function renderDirectoryStatus(reserves) {
  for (const label of document.querySelectorAll('[data-funded-token-list] [data-airdrop-mint]'))
    label.textContent = `${label.dataset.symbol} · ${airdropDirectoryStatus(reserves, label.dataset.airdropMint, EXPLORE_CLUSTER)}`;
}
async function refreshFundedHolderTokens() {
  const request = ++policyFetchRevision;
  try {
    const response = await fetch('/api/launches', { signal: AbortSignal.timeout(8000) });
    if (!response.ok) throw new Error('Unavailable');
    const launches = await response.json();
    if (!Array.isArray(launches)) throw new Error('Invalid launch list');
    if (request !== policyFetchRevision) return;
    homeLaunchPolicyStatus = 'ready';
    homeVerifiedLaunches = launches.filter(launch => launch.onchainVerified === true && launch.cluster === EXPLORE_CLUSTER && launch.mint);
    launchNames = new Map(homeVerifiedLaunches
      .map(launch => [launch.mint, launch.symbol || launch.name || 'Coin']));
    schedule = selectPublishedSchedule();
    renderClocks();
    const tokens = homeVerifiedLaunches.filter(launch => ['$RICH', '$FUNDED'].includes(launch.communityAirdrop?.eligibility?.asset)
      && Number.isSafeInteger(Number(launch.communityAirdrop?.reservedTokens))
      && Number(launch.communityAirdrop.reservedTokens) > 0
      && Number.isFinite(Number(launch.communityAirdrop?.allocationPercent))
      && Number(launch.communityAirdrop.allocationPercent) > 0)
      .sort((a, b) => Number(b.createdTimestamp || 0) - Number(a.createdTimestamp || 0));
    homeFundedTokens = tokens;
    homeReserves = null;
    renderHomeRewardCards();
    for (const panel of panels) {
      const directory = fundedDirectory(panel);
      directory.querySelector('[data-funded-token-count]').textContent = `${tokens.length} planned ${tokens.length === 1 ? 'airdrop' : 'airdrops'}`;
      const list = directory.querySelector('[data-funded-token-list]');
      list.replaceChildren();
      if (!tokens.length) {
        const empty = document.createElement('li');
        empty.className = 'funded-token-empty';
        empty.textContent = 'No verified $RICH holder token allocations are published yet.';
        list.append(empty);
        continue;
      }
      for (const launch of tokens) {
        const item = document.createElement('li');
        const link = document.createElement('a');
        link.href = `/token/${encodeURIComponent(launch.mint)}`;
        link.className = 'funded-token-row';
        const avatar = document.createElement('span');
        avatar.className = 'funded-token-avatar';
        avatar.setAttribute('aria-hidden', 'true');
        avatar.textContent = String(launch.symbol || launch.name || 'T').slice(0, 1).toUpperCase();
        const identity = document.createElement('span');
        identity.className = 'funded-token-identity';
        const name = document.createElement('strong');
        name.textContent = launch.name || launch.symbol || 'Unnamed token';
        const symbol = document.createElement('small');
        symbol.dataset.airdropMint = launch.mint;
        symbol.dataset.symbol = launch.symbol || 'TOKEN';
        symbol.textContent = `${symbol.dataset.symbol} · ${airdropDirectoryStatus(null, launch.mint, EXPLORE_CLUSTER)}`;
        identity.append(name, symbol);
        const amount = document.createElement('span');
        amount.className = 'funded-token-amount';
        const reserved = document.createElement('strong');
        reserved.textContent = `${Number(launch.communityAirdrop.reservedTokens).toLocaleString()} ${launch.symbol || 'tokens'}`;
        const share = document.createElement('small');
        share.textContent = `${Number(launch.communityAirdrop.allocationPercent).toLocaleString(undefined, { maximumFractionDigits: 2 })}% of supply`;
        amount.append(reserved, share);
        const arrow = document.createElement('span');
        arrow.className = 'funded-token-arrow';
        arrow.textContent = 'View coin →';
        link.append(avatar, identity, amount, arrow);
        item.append(link);
        list.append(item);
        loadFundedTokenLogo(avatar, launch);
      }
    }
    const revision = ++fundedFetchRevision;
    if (!tokens.length) return;
    if (homeSpotlight) void refreshCurrentFundedReceivers(revision);
    void fetch('/api/airdrops/reserves', { signal:AbortSignal.timeout(30000) })
      .then(response => response.ok ? response.json() : { status:'unavailable' })
      .then(reserves => { if (revision === fundedFetchRevision) { homeReserves = reserves; renderHomeRewardCards(); renderDirectoryStatus(reserves); } })
      .catch(() => { if (revision === fundedFetchRevision) { homeReserves = { status: 'unavailable' }; renderHomeRewardCards(); renderDirectoryStatus(homeReserves); } });
  } catch {
    if (request !== policyFetchRevision) return;
    homeLaunchPolicyStatus = 'unavailable';
    fundedFetchRevision += 1;
    homeVerifiedLaunches = [];
    homeFundedTokens = [];
    homeReserves = null;
    launchNames = new Map();
    schedule = null;
    renderClocks();
    renderHomeRewardCards();
    for (const panel of panels) {
      const directory = fundedDirectory(panel);
      directory.querySelector('[data-funded-token-count]').textContent = 'Unavailable';
      directory.querySelector('[data-funded-token-list]').innerHTML = '<li class="funded-token-empty">Verified token allocations are unavailable right now.</li>';
    }
  }
}
async function refreshCurrentFundedReceivers(revision) {
  let result = { status:'unavailable' };
  try {
    const configResponse = await fetch('/api/token-config', { signal:AbortSignal.timeout(8000) });
    if (!configResponse.ok) throw new Error('Mint config unavailable');
    const config = await configResponse.json();
    if (config.cluster !== EXPLORE_CLUSTER || !/^[1-9A-HJ-NP-Za-km-z]{32,44}$/.test(config.fundedMint || '')) throw new Error('Mint unavailable');
    const response = await fetch(`/api/tokens/${encodeURIComponent(config.fundedMint)}/token-accounts`, { signal:AbortSignal.timeout(15000) });
    if (!response.ok) throw new Error('Wallets unavailable');
    const data = await response.json();
    if (data.cluster !== EXPLORE_CLUSTER || data.mint !== config.fundedMint
      || data.coverage !== 'complete-account-list' || !Array.isArray(data.accounts)) throw new Error('Complete wallet list unavailable');
    const wallets = new Set();
    for (const row of data.accounts) {
      if (!/^\d+$/.test(String(row?.amount)) || !/^[1-9A-HJ-NP-Za-km-z]{32,44}$/.test(row?.wallet || ''))
        throw new Error('Unverified wallet owner');
      if (BigInt(row.amount) > 0n) wallets.add(row.wallet);
    }
    result = { wallets };
  } catch { /* Do not present a partial account sample as an estimated recipient count. */ }
  if (revision === fundedFetchRevision) { homeReceiverEstimate = result; renderHomeRewardCards(); }
}
let schedule = null, offset = 0, scheduleRows = [];
function selectPublishedSchedule() {
  if (!launchNames.size) return null;
  const mint = location.pathname.match(/^\/token\/([^/]+)$/)?.[1];
  return selectDisplaySchedule(scheduleRows.filter(row => launchNames.has(row?.mint)), mint, Date.now() + offset);
}

function renderHomeClocks() {
  if (!homeSpotlight) return;
  const now = Date.now() + offset;
  for (const card of homeSpotlight.querySelectorAll('.home-reward-token-card')) {
    const timing = card.querySelector('.home-rewards-timing');
    const label = card.querySelector('.home-reward-clock-label');
    const value = card.querySelector('.home-reward-clock');
    const progressTrack = card.querySelector('.home-reward-curve-track');
    progressTrack.hidden = true;
    timing.hidden = false;
    label.removeAttribute('title');
    const expiresAt = Number(card.dataset.claimExpiresAt);
    if (expiresAt > 0 && expiresAt <= now) {
      renderHomeRewardCards();
      return;
    }
    if (expiresAt > now) {
      label.textContent = 'Claim window closes in';
      value.textContent = countdownText(Math.ceil((expiresAt - now) / 1000));
      continue;
    }
    if (expiresAt > 0) card.querySelector('.home-reward-token-proof').textContent = 'Claim window ended';
    const mint = card.dataset.scheduleMint;
    const row = mint ? selectDisplaySchedule(scheduleRows.filter(item => item?.mint === mint && item.asset === 'SOL'), mint, now) : null;
    const clock = distributionClock(row, now);
    const progress = verifiedCurveProgress(card.dataset.rewardMint);
    if (!row && !(expiresAt > 0) && card.dataset.airdropStatus !== 'drop-closed'
      && card.dataset.hasAirdropPolicy === 'true' && progress != null) {
      label.textContent = 'Curve progress';
      label.title = 'The verified Pump bonding curve fill is a step toward migration, not a migration countdown.';
      value.textContent = `${Math.round(progress)}%`;
      progressTrack.hidden = false;
      progressTrack.querySelector('i').style.width = `${progress}%`;
      continue;
    }
    if (!row || clock.remaining == null) {
      timing.hidden = true;
      continue;
    }
    label.textContent = clock.label;
    value.textContent = countdownText(clock.remaining);
  }
}
document.addEventListener('funded:verified-curves', renderHomeClocks);
function renderClocks() {
  const clock = distributionClock(schedule, Date.now() + offset);
  renderHomeClocks();
  for (const panel of panels) {
    panel.querySelector('[data-clock-label]').textContent = clock.label;
    const countdown = panel.querySelector('[data-clock]');
    countdown.hidden = clock.remaining == null;
    if (clock.remaining != null) countdown.textContent = countdownText(clock.remaining);
    const coin = panel.querySelector('[data-clock-coin]');
    coin.hidden = !schedule?.mint;
    if (schedule?.mint) {
      updateCompactTokenLink(coin,{mint:schedule.mint,launch:homeVerifiedLaunches.find(row=>row.mint===schedule.mint)});
    }
    const dates = panel.querySelector('[data-clock-dates]');
    dates.hidden = !schedule?.cutoffAt || !schedule?.payoutAt;
    if (!dates.hidden) {
      panel.querySelector('[data-clock-cutoff]').textContent = utcMoment(schedule.cutoffAt);
      panel.querySelector('[data-clock-payout]').textContent = utcMoment(schedule.payoutAt);
    }
  }
}
function rewardRetryCopy(data) {
  const retryAt = Date.parse(data.retryNotBefore);
  if (data.status !== 'unavailable' || !Number.isFinite(retryAt)) return '';
  const serverNow = Date.parse(data.serverTime);
  if (retryAt <= (Number.isFinite(serverNow) ? serverNow : Date.now())) return ' The minimum 15-minute cooldown has elapsed; awaiting a new worker report.';
  const localTime = new Date(retryAt).toLocaleString([], { month:'short', day:'numeric', hour:'numeric', minute:'2-digit' });
  return ` Earliest worker retry: ${localTime} (your time).`;
}
async function refreshSchedules({ retry = true } = {}) {
  try {
    const response = await fetch('/api/rewards/automatic', { signal: AbortSignal.timeout(15000) });
    if (!response.ok) throw new Error('Unavailable');
    const data = await response.json();
    const time = Date.parse(data.serverTime);
    if (Number.isFinite(time)) offset = time - Date.now();
    scheduleRows = ['active', 'degraded'].includes(data.status) && Array.isArray(data.schedules) ? data.schedules : [];
    schedule = selectPublishedSchedule();
    renderHomeRewardCards();
    const retryCopy = rewardRetryCopy(data);
    for (const panel of panels) {
      panel.querySelector('.preview-chip').textContent = data.status === 'active' ? 'Schedule active' : data.status === 'degraded' ? 'Schedule needs attention' : 'Schedule unavailable';
      panel.querySelector('.preview-chip').dataset.state = data.status === 'active' ? 'active' : 'unavailable';
      const status = panel.querySelector('[data-auto-status]');
      status.hidden = data.status === 'active';
      status.textContent = `${data.reason || 'Reward schedules are temporarily unavailable.'}${retryCopy}`;
    }
  } catch {
    schedule = null;
    scheduleRows = [];
    renderHomeRewardCards();
    for (const panel of panels) {
      panel.querySelector('.preview-chip').textContent = 'Schedules unavailable';
      panel.querySelector('.preview-chip').dataset.state = 'unavailable';
      const status = panel.querySelector('[data-auto-status]');
      status.hidden = false;
      status.textContent = 'Reward schedules are temporarily unavailable.';
    }
    if (retry) setTimeout(() => { if (!document.hidden) void refreshSchedules({ retry:false }); }, 1500);
  }
  renderClocks();
}
async function refreshXRoute() {
  try {
    const response = await fetch('/api/x-fee/status', { signal:AbortSignal.timeout(8000) });
    homeXRouteReady = response.ok && (await response.json()).ready === true;
  } catch { homeXRouteReady = false; }
  renderSimpleRewardCards('x');
}
async function refreshHomePaidSummary() {
  let result = { status:'unavailable', tokens:new Map() };
  try {
    const response = await fetch('/api/rewards/experience', { signal:AbortSignal.timeout(18000) });
    if (!response.ok) throw new Error('Reward receipts unavailable');
    const data = await response.json();
    if (data.cluster !== EXPLORE_CLUSTER || !['onchain-indexed', 'partial', 'no-records'].includes(data.evidence?.status)
      || !Array.isArray(data.tokens)) throw new Error('Verified reward coverage unavailable');
    result = { status:data.evidence.status, tokens:new Map(data.tokens.filter(row => row?.mint).map(row => [row.mint, row])) };
  } catch { /* Do not present missing receipt coverage as zero paid. */ }
  homePaidSummary = result;
  renderSimpleRewardCards('coin');
  renderSimpleRewardCards('x');
}
if (panels.length) {
  // Publish the loading panels immediately; provider responses update them independently.
  // Slow reward services must not block workspace navigation during module import.
  const visible = () => !document.hidden && automaticRewardsRouteVisible(location)
    && [homeSpotlight, ...panels].some(panel => panel?.checkVisibility());
  let refreshedAt = 0;
  const refreshVisible = () => {
    if (!visible() || Date.now() - refreshedAt < 30_000) return;
    refreshedAt = Date.now();
    void Promise.allSettled([refreshSchedules(), refreshFundedHolderTokens(), refreshXRoute(), refreshHomePaidSummary()]);
  };
  refreshVisible();
  // In-page tabs (Rewards → Coin holder) reveal a panel without a route change; load it when it appears.
  if (typeof IntersectionObserver === 'function') {
    const seen = new IntersectionObserver(entries => { if (entries.some(entry => entry.isIntersecting)) refreshVisible(); });
    for (const panel of panels) seen.observe(panel);
  }
  window.addEventListener('funded:route-change', refreshVisible);
  window.addEventListener('funded:layout-change', refreshVisible);
  document.addEventListener('visibilitychange', refreshVisible);
  setInterval(refreshVisible, 30000);
  setInterval(() => { if (visible()) renderClocks(); }, 1000);
}
