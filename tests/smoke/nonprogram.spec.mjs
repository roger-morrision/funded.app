import {test,expect} from '@playwright/test';
// Use Wrapped SOL (So11111111111111111111111111111111111111112) as the default test mint
// It's a valid 44-char SPL token mint that exists on all clusters
const mint=process.env.SMOKE_TOKEN_MINT||'So11111111111111111111111111111111111111112';

// Public UI and browser persistence only. No injected wallet, signatures or funds.
test('guest favorites survive reload and can be removed',async({page})=>{
  // Match the API's unavailable-wallet response so local Devnet autoconnect
  // cannot change this test's guest persistence scope, including after reload.
  await page.route('**/api/dev-wallet',route=>route.fulfill({status:503,contentType:'application/json',
    body:JSON.stringify({error:'Local Solana wallet role is not configured.'})}));
  await page.goto('/token/'+mint);
  // The initial document includes the token controls while Home is still
  // visible. Wait for the deep route to mount before testing its controls.
  await expect(page.locator('body')).toHaveClass(/\bpage-route-coin\b/, { timeout:20_000 });
  const star=page.locator('#coin-watch');
  await expect(star).toBeVisible();await star.click();await expect(star).toHaveAttribute('aria-pressed','true');
  await expect.poll(()=>page.evaluate(m=>JSON.parse(localStorage.getItem('richpad.favorites.guest')||'[]').includes(m),mint)).toBe(true);
  await page.reload();
  // Wait for token page to fully load and restore favorites
  await page.waitForSelector('#coin-page-title', { state: 'visible', timeout: 10000 });
  await expect(star).toHaveAttribute('aria-pressed','true');
  await star.click();await expect(star).toHaveAttribute('aria-pressed','false');
  await page.reload();
  await page.waitForSelector('#coin-page-title', { state: 'visible', timeout: 10000 });
  await expect(star).toHaveAttribute('aria-pressed','false');
});

test('referral links preserve first touch across navigation and reload',async({page})=>{
  const first='FND-123456ABCDEF',second='FND-ABCDEF654321';
  const read=()=>page.evaluate(()=>Object.entries(localStorage).flatMap(([key,value])=>{
    if(!key.includes('referral'))return [];try{const row=JSON.parse(value);return row?.lock==='first-touch'?[row]:[];}catch{return [];}
  }));
  await page.goto('/?ref='+first+'&src=copy#referrals');
  // Wait for referral code to be processed and stored
  await page.waitForFunction(() => {
    const entries = Object.entries(localStorage);
    return entries.some(([key, value]) => {
      if (!key.includes('referral')) return false;
      try {
        const row = JSON.parse(value);
        return row?.lock === 'first-touch' && row?.code === 'FND-123456ABCDEF';
      } catch { return false; }
    });
  }, { timeout: 10000 });
  await expect.poll(async()=> (await read()).some(row=>row.code===first)).toBe(true);
  await page.goto('/?ref='+second+'#explore');await page.reload();
  const rows=await read();expect(rows.some(row=>row.code===first)).toBe(true);expect(rows.some(row=>row.code===second)).toBe(false);
});

test('token trading controls and boost dialog remain usable without signing',async({page,request})=>{
  const feed=await request.get('/api/pump/explore?limit=10&sort=last_trade_timestamp');
  expect(feed.ok(),'Explore feed is available').toBe(true);
  const items=(await feed.json()).items||[];
  const tradeMint=process.env.SMOKE_TOKEN_MINT||items.find(item=>item.mint)?.mint;
  test.skip(!tradeMint,'No indexed token is available for trading controls.');
  await page.goto('/token/'+tradeMint);
  // Wait for the trade panel to load (it may be hidden initially if token data is loading)
  await page.waitForSelector('#trade-panel', { state: 'attached', timeout: 10000 });
  // Wait for trade controls to be available - simple wait
  await expect(page.locator('#trade-amount')).toBeVisible({ timeout: 30000 });
  await page.locator('#trade-amount').fill('0.1');await page.locator('#trade-slippage').fill('2');
  await expect(page.locator('#trade-amount')).toHaveValue('0.1');await expect(page.locator('#trade-slippage')).toHaveValue('2');
  await page.getByRole('button',{name:'Sell',exact:true}).click();await expect(page.locator('#trade-submit')).toContainText(/Sell/);
  await page.getByRole('button',{name:'Buy',exact:true}).click();await expect(page.locator('#trade-submit')).toContainText(/Buy/);
  await page.locator('#coin-boost').click();
  await expect(page.locator('dialog[open], [role="dialog"]:visible').first()).toBeVisible();
  await expect(page.getByRole('button',{name:'Boost for free (admin)'})).toHaveCount(0);
});
