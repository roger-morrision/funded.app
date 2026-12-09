import { test, expect } from '@playwright/test';

// Every public page, opened without a wallet. `title` is the start of the
// document title once the route has rendered.
const PAGES = [
  { path: '/', title: /^Home/ },
  { path: '/#explore', title: /^Explore/ },
  { path: '/#top100', title: /^Top 100/ },
  { path: '/#portfolio', title: /^Portfolio/ },
  { path: '/#rewards', title: /^Rewards/ },
  { path: '/#payments', title: /^Rewards/ },
  { path: '/#calls', title: /^Coin calls/ },
  { path: '/#creators', title: /^Creators/ },
  { path: '/#referrals', title: /^Referrals/ },
  { path: '/#bonuses', title: /^Daily bonuses/ },
  { path: '/#airdrops', title: /^Airdrops/ },
  { path: '/#leaderboard', title: /^Leaderboard/ },
  { path: '/#list', title: /^Get listed/ },
  { path: '/#buybacks', title: /^Burn \$RICH/ },
  { path: '/#docs', title: /^Docs/ },
];

// Time for polled data (market figures, rankings) to arrive after the route renders.
const SETTLE_MS = 5_000;
// Statuses that mean "slow down", not "broken".
const TOLERATED_STATUS = new Set([429]);

// Collects uncaught script errors and failed same-origin API reads for one page.
function watch(page, origin) {
  const problems = [];
  page.on('pageerror', error => problems.push(`script error: ${error.message}`));
  page.on('response', response => {
    const url = new URL(response.url());
    if (url.origin !== origin || !url.pathname.startsWith('/api/')) return;
    // Anonymous listing visitors receive 401 from this capability probe.
    if (response.status() === 401 && response.request().method() === 'GET'
      && url.pathname === '/api/auth/admin' && !url.search) return;
    if (response.status() >= 400 && !TOLERATED_STATUS.has(response.status()))
      problems.push(`${response.status()} ${response.request().method()} ${url.pathname}`);
  });
  return problems;
}

// Figures (amounts, percentages, counts) cut off by an ellipsis. Names and
// addresses may be shortened on purpose, so only numeric text is checked.
function clippedFigures() {
  const figure = /^[\s≈~+\-−$\d.,KMBT%·()×x]+$/;
  const out = [];
  for (const el of document.querySelectorAll('#main-content *')) {
    if (el.children.length > 2 || !el.offsetParent) continue;
    const style = getComputedStyle(el);
    if (style.textOverflow !== 'ellipsis' || el.scrollWidth <= el.clientWidth + 1) continue;
    const text = el.textContent.trim();
    if (text && /\d/.test(text) && figure.test(text)) out.push(`${el.tagName.toLowerCase()}.${el.className || '-'}: "${text}"`);
  }
  return out;
}

async function open(page, path, title) {
  await page.goto(path, { waitUntil: 'domcontentloaded' });
  if (title) await expect(page).toHaveTitle(title, { timeout: 20_000 });
  await page.waitForTimeout(SETTLE_MS);
}

async function expectHealthy(page, problems) {
  expect(problems, 'script errors or failed API reads').toEqual([]);
  expect(await page.evaluate(clippedFigures), 'figures cut off by an ellipsis').toEqual([]);
  const overflow = await page.evaluate(() => document.documentElement.scrollWidth - window.innerWidth);
  expect(overflow, 'page scrolls horizontally').toBeLessThanOrEqual(1);
}

for (const { path, title } of PAGES) {
  test(`page ${path}`, async ({ page, baseURL }) => {
    const problems = watch(page, new URL(baseURL).origin);
    await open(page, path, title);
    await expect(page.locator('#main-content')).toBeVisible();
    await expectHealthy(page, problems);
  });
}

test('Airdrops keeps the wallet gate and searchable directory attached', async ({ page }) => {
  // Keep this wallet-gate test anonymous even with local Devnet autoconnect.
  await page.route('**/api/dev-wallet', route => route.fulfill({ status:503, contentType:'application/json',
    body:JSON.stringify({ error:'Local Solana wallet role is not configured.' }) }));
  await page.goto('/#airdrops', { waitUntil: 'domcontentloaded' });
  // A lazy route can mount after DOMContentLoaded; use the same semantic
  // readiness gate as the public-page checks before inspecting its controls.
  await expect(page).toHaveTitle(/^Airdrops/, { timeout: 20_000 });
  const airdrops = page.locator('#airdrops');
  await expect(airdrops.getByRole('heading', { name: 'Airdrops', exact: true })).toBeVisible();
  await expect(airdrops.getByRole('region', { name: 'Wallet eligibility' })
    .getByRole('button', { name: 'Connect wallet' })).toBeVisible({ timeout: 10_000 });
  const directory = airdrops.locator('#airdrop-directory');
  // Accept both 'ready' and 'unavailable' - when no community reserves exist, status is 'unavailable'
  // but the directory element should still be attached and functional
  await expect(directory).toHaveAttribute('data-index-status', /^(ready|unavailable)$/);
  await expect(directory).toHaveAttribute('data-all-count', /^\d+$/);
  const count = Number(await directory.getAttribute('data-all-count'));
  expect(Number.isSafeInteger(count) && count >= 0, 'confirmed indexed airdrop count').toBe(true);
  test.info().annotations.push({ type: 'airdrop-directory-state', description: JSON.stringify({ indexed: count }) });
  const search = airdrops.locator('#airdrop-search');
  await expect(search).toBeAttached();
  await expect(search).toHaveAttribute('aria-label', 'Search airdrops by name, ticker, or token address');
  if (count === 0) {
    // Existing empty-directory styling hides filters; the nodes must stay attached.
    await expect(airdrops).toHaveClass(/\bno-indexed-programs\b/);
    await expect(directory).toHaveText('No airdrops yet.');
    await expect(search).toBeHidden();
  } else {
    await expect(search).toBeVisible();
    await search.fill('Example launch');
    await expect(search).toHaveValue('Example launch');
    await search.clear();
    await expect(search).toHaveValue('');
  }
});

// Token and wallet pages need a real address; take them from the live directory.
test('token page for an Explore coin', async ({ page, request, baseURL }) => {
  const feed = await (await request.get('/api/pump/explore?limit=10&sort=last_trade_timestamp')).json();
  // Use a valid mint from the explore feed, or fall back to Wrapped SOL
  const coin = (feed.items || []).find(item => item.mint && item.mint.length === 44);
  const testMint = coin?.mint || 'So11111111111111111111111111111111111111112';
  test.skip(!coin, 'Explore directory is empty');
  const problems = watch(page, new URL(baseURL).origin);
  await open(page, `/token/${testMint}`);
  await expect(page.locator('#coin-page-title')).not.toHaveText(/^\s*$/);
  await expectHealthy(page, problems);
});

test('wallet page for a recent caller', async ({ page, request, baseURL }) => {
  const calls = await (await request.get('/api/callouts')).json();
  const wallet = calls.callouts?.[0]?.author;
  // Fallback to a known test wallet if no callouts
  const testWallet = wallet || 'So11111111111111111111111111111111111111112';
  test.skip(!wallet, 'No calls to take a wallet from');
  const problems = watch(page, new URL(baseURL).origin);
  await open(page, `/wallet/${testWallet}`, /^Wallet/);
  await expectHealthy(page, problems);
});

test('Top 100 keeps its sort in the address', async ({ page, baseURL }) => {
  const problems = watch(page, new URL(baseURL).origin);
  await open(page, '/?top.sort=volume#top100', /^Top 100/);
  await expect(page.locator('[data-top-sort="volume"]')).toHaveAttribute('aria-pressed', 'true');
  await expectHealthy(page, problems);
});
