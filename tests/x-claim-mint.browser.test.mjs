import test from 'node:test';
import assert from 'node:assert/strict';
import {readFile, mkdir} from 'node:fs/promises';
import {chromium, expect} from '@playwright/test';
import {createServer} from 'vite';

test('the X claim popup shows the selected full token mint and refreshes it without affecting other summaries', async t => {
  const server = await createServer({server:{host:'127.0.0.1',port:0},logLevel:'silent'});
  t.after(() => server.close()); await server.listen();
  const browser = await chromium.launch(); t.after(() => browser.close());
  const page = await browser.newPage();
  const shell = await readFile(new URL('../index.html', import.meta.url), 'utf8');
  const styles = [...shell.matchAll(/<link[^>]*rel="stylesheet"[^>]*>/g)].map(match => match[0]).join('\n');
  const dialog = shell.match(/<dialog class="info-dialog x-claim-dialog"[\s\S]*?<\/dialog>/)[0];
  await page.route('**/mint-fixture', route => route.fulfill({contentType:'text/html', body:`<meta charset="utf-8"><meta name="viewport" content="width=device-width,initial-scale=1">${styles}<body class="page-route page-route-payments product-experience-style"><main id="main-content"><button id="x-sign-in" data-connected="true">X connected</button><input id="sol-claim-id" value="selected"><p id="sol-claim-status"></p><div id="sol-claim-list"><div data-claim-id="selected" data-claim-scope="per-mint-v3" data-claim-status="ready" data-claim-summary="Unclaimed 0.000000001 SOL from EXAMPLE"></div></div><div id="other-review"></div></main>${dialog}</body>`}));
  await page.goto(`http://127.0.0.1:${server.httpServer.address().port}/mint-fixture`);
  const mint = 'C5JFX2W3YtLDmiZeUTcYjfLqXPWmW2GZZC5fbxv7ut64';
  await page.evaluate(async mint => {
    const {syncXClaimFlow} = await import('/src/features/rewards/x-claim-view.js');
    window.selectMint = mint => {
      document.querySelector('[data-claim-id]').dataset.mint = mint;
      syncXClaimFlow({captureWalletSession:()=>({address:'ReceivingWallet'})});
    };
    window.selectMint(mint);
    (await import('/src/features/rewards/x-claim-dialog.js')).openXClaimDialog();
    (await import('/src/features/shared/transaction-review.js')).renderTransactionReview(document.querySelector('#other-review'), {amount:'1 SOL'});
  }, mint);
  const row = page.locator('#selected-claim-review [data-transaction-review] > div').filter({has:page.locator('dt', {hasText:/^Token mint$/})});
  await expect(row.locator('dd')).toHaveText(mint);
  await expect(page.locator('#x-claim-dialog dt', {hasText:/^Network$/})).toHaveCount(0);
  await expect(page.locator('#selected-claim-summary, #claim-binding-wallet')).toHaveCount(0);
  await expect(page.locator('#x-claim-dialog')).not.toContainText('Choose where the SOL will arrive');
  await expect(page.locator('#other-review dt', {hasText:/^Network$/})).toHaveCount(1);
  await expect(page.locator('#other-review')).not.toContainText('Token mint');
  await mkdir('tmp', {recursive:true});
  for (const width of [320,390,900,1280]) {
    await page.setViewportSize({width,height:1000});
    const visual = await row.locator('dd').evaluate(node => {
      const style = getComputedStyle(node), box = node.getBoundingClientRect(), dialog = node.closest('dialog').getBoundingClientRect();
      return {overflow:document.documentElement.scrollWidth>innerWidth, fits:node.scrollWidth<=node.clientWidth+1 && box.right<=dialog.right, color:style.color, fontSize:style.fontSize, textOverflow:style.textOverflow};
    });
    assert.equal(visual.overflow,false); assert.equal(visual.fits,true); assert.notEqual(visual.textOverflow,'ellipsis');
    console.log(JSON.stringify({width,...visual}));
    await page.screenshot({path:`tmp/x-claim-mint-${width}.png`,fullPage:true});
  }
  await page.evaluate(() => window.selectMint('SecondMintAddress'));
  await expect(row.locator('dd')).toHaveText('SecondMintAddress');
  await expect(page.locator('#selected-claim-review')).not.toContainText(mint);
  await page.evaluate(() => window.selectMint(''));
  await expect(row.locator('dd')).toHaveText('Unavailable');
  await page.evaluate(() => window.selectMint('<img src=x onerror=alert(1)>'));
  await expect(row.locator('dd')).toHaveText('<img src=x onerror=alert(1)>');
  await expect(row.locator('img')).toHaveCount(0);
});
