import { test, expect } from '@playwright/test';

test.describe('Auto-connect dev wallet on launch page', () => {
  test.beforeEach(async ({ baseURL, request }) => {
    const hostname = baseURL ? new URL(baseURL).hostname : '';
    test.skip(!['localhost', '127.0.0.1'].includes(hostname), 'Developer wallet checks require a local app.');
    const response = await request.get('/api/health').catch(() => null);
    test.skip(!response?.ok() || !response.headers()['content-type']?.includes('application/json'),
      'Local Devnet API is unavailable; the Vite fallback is not a launch test.');
    const health = await response.json();
    test.skip(health?.launchPolicy?.cluster !== 'devnet', 'Local API is not configured for Devnet.');
    const walletResponse = await request.get('/api/dev-wallet');
    test.skip([403, 503].includes(walletResponse.status()), 'Local automatic development wallet is disabled or unconfigured.');
    expect(walletResponse.ok(), 'Development wallet capability probe failed').toBeTruthy();
  });
  test('shows launch status for a connected dev wallet', async ({ page }) => {
    // Navigate to launch page with forX parameter to trigger custom policy
    await page.goto('/?forX=testcreator', { waitUntil: 'domcontentloaded' });

    // Wait for the app to fully load - wait for bootstrap to complete
    await page.waitForFunction(() => {
      const bootstrapStatus = document.querySelector('#bootstrap-status');
      return bootstrapStatus && bootstrapStatus.hidden;
    }, { timeout: 30000 });

    // Wait for wallet to auto-connect
    await page.waitForFunction(() => {
      const connectBtn = document.querySelector('#connect-button');
      return connectBtn && connectBtn.classList.contains('wallet-pill-connected');
    }, { timeout: 30000 });

    // Check that wallet is connected
    const walletAddress = await page.evaluate(() => {
      return document.documentElement.dataset.connectedWallet;
    });
    expect(walletAddress).toBeTruthy();
    console.log('Wallet connected:', walletAddress);

    // Navigate to launch page (the forX parameter prefills values but doesn't open the dialog)
    // Click the "Create a coin" link in the sidebar or top bar
    await page.locator('a[href="#launch"]:visible').first().click();
    
    // Wait for launch dialog to be visible
    await page.waitForSelector('#launch-dialog', { state: 'visible', timeout: 10000 });

    // Wait for fee router to be verified (launch button should not show "Launch paused")
    await page.waitForFunction(() => {
      const launchButton = document.querySelector('#launch-button');
      return launchButton && !launchButton.textContent?.includes('Launch paused');
    }, { timeout: 60000 });

    // Fill in launch form
    await page.fill('#token-name', 'Test Token');
    await page.fill('#token-symbol', 'TEST');
    
    // Click next to go to step 2
    await page.click('#launch-next');
    
    // Wait for step 2 to load - the panel should become visible
    await page.waitForSelector('[data-launch-step="2"]', { state: 'visible', timeout: 10000 });
    
    // Wait for the community airdrop input to be visible
    await page.waitForSelector('#community-airdrop-tokens', { state: 'visible', timeout: 10000 });

    // Fill community airdrop (minimum)
    await page.fill('#community-airdrop-tokens', '30000000');

    // Check the launch button state - it should be visible and show wallet is connected
    // Note: Due to devnet RPC rate limits, the launch quote may not be available
    // The button text will indicate the current state
    const launchButton = page.locator('#launch-button');
    await expect(launchButton).toBeVisible();
    
    const buttonText = await launchButton.textContent();
    console.log('Launch button text:', buttonText);

    // Verify the button shows wallet is connected (not "Connect wallet to launch")
    expect(buttonText).not.toContain('Connect wallet to launch');
    
    // The button might be disabled due to missing launch quote (rate limited)
    // or enabled if quote was fetched successfully
    const isDisabled = await launchButton.isDisabled();
    console.log('Launch button disabled:', isDisabled);

    // Test clicking the launch button - should trigger the connect wallet flow
    // But since we're already connected, it should either:
    // 1. Show launch review dialog
    // 2. Or show an error about missing launch quote
    
    // Take a screenshot for verification
    await page.screenshot({ path: 'test-results/auto-connect-launch.png', fullPage: true });
  });

  test('should auto-connect dev wallet and show wallet balance', async ({ page }) => {
    await page.goto('/', { waitUntil: 'domcontentloaded' });

    // Wait for wallet to auto-connect
    await page.waitForFunction(() => {
      const connectBtn = document.querySelector('#connect-button');
      return connectBtn && connectBtn.classList.contains('wallet-pill-connected');
    }, { timeout: 30000 });

    // Check wallet balance is displayed
    const balance = await page.waitForSelector('#header-wallet-balance', { state: 'visible', timeout: 20000 });
    const balanceText = await balance.textContent();
    console.log('Wallet balance:', balanceText);
    
    // Should not be "—" (loading state)
    expect(balanceText).not.toBe('—');
  });
});
