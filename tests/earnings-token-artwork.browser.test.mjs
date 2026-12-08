import test from 'node:test';
import assert from 'node:assert/strict';
import {readFile} from 'node:fs/promises';
import {createServer} from 'vite';
import {chromium} from '@playwright/test';

test('creator and referral earnings show decorative token artwork, safe fallback and full claim details on mobile',async()=>{
 const server=await createServer({server:{host:'127.0.0.1',port:0},logLevel:'silent'});await server.listen();
 const browser=await chromium.launch();
 try{
  const index=await readFile(new URL('../index.html',import.meta.url),'utf8');
  const styles=[...index.matchAll(/<link\b[^>]*rel="stylesheet"[^>]*>/g)].map(match=>match[0]).join('');
  const page=await browser.newPage({viewport:{width:320,height:1100}}),errors=[];
  page.on('pageerror',error=>errors.push(error.message));
  await page.route('**/artwork-fixture',route=>route.fulfill({contentType:'text/html',body:`<meta name="viewport" content="width=device-width,initial-scale=1">${styles}<body class="page-route page-route-rewards product-experience-style"><main id="main-content"><section id="payments" class="section-block x-claim-page"><div id="creator-claim-panel" class="panel action-panel earnings-claim-panel"></div><div id="referral-claim-panel" class="panel action-panel earnings-claim-panel"></div></section></main>`}));
  await page.route('**/fixtures/earnings-logo.svg',route=>route.fulfill({contentType:'image/svg+xml',body:'<svg xmlns="http://www.w3.org/2000/svg" width="24" height="24"><rect width="24" height="24" fill="gold"/></svg>'}));
  await page.route('**/devnet-images/**',route=>route.fulfill({status:404,body:''}));
  await page.goto(`http://127.0.0.1:${server.httpServer.address().port}/artwork-fixture`);
  const mints=['33NPS7SsXjrY81c3dmKj1y8PFPtNLr3foCnZ3kJJFZzf','So11111111111111111111111111111111111111112'];
  await page.evaluate(async mints=>{
   const {renderEarningsPanel}=await import('/src/features/shared/earnings-panel.js');
   const coins=[{mint:mints[0],label:'$Long Creator Token Name',imageUri:'/fixtures/earnings-logo.svg',detail:'Creator fee share',earned:30n,paid:10n,claimable:19n,pending:1n},
    {mint:mints[1],label:'$Fallback Token',earned:20n,paid:2n,claimable:18n,pending:0n}];
   const summary={total:{earned:50n,paid:12n,claimable:37n,pending:1n},coins};
   window.claimedMints=[];
   for(const [id,protectAmounts] of [['creator-claim-panel',false],['referral-claim-panel',true]])renderEarningsPanel(document.querySelector(`#${id}`),{
    title:protectAmounts?'Referral bonus':'Creator fees',summary,protectAmounts,claimLabel:'Claim all',onClaim:()=>{},onClaimCoin:mint=>window.claimedMints.push(mint)});
  },mints);
  for(const width of [320,390]){
   await page.setViewportSize({width,height:1100});
   for(const id of ['creator-claim-panel','referral-claim-panel']){
    const row=page.locator(`#${id} [data-mint="${mints[0]}"]`),logo=row.locator('.earnings-token-logo');
    await row.scrollIntoViewIfNeeded();await logo.locator('img').waitFor();
    assert.equal(await logo.getAttribute('aria-hidden'),'true');assert.equal(await logo.locator('img').getAttribute('alt'),'');
    assert.equal(await row.locator('.earnings-token-identity .earnings-token-name a').textContent(),'$Long Creator Token Name');
    assert.equal(await row.locator('a').getAttribute('href'),`/token/${mints[0]}`);
    assert.match(await row.textContent(),/Claimed 0\.00000001 SOL/);assert.match(await row.textContent(),/Unclaimed 0\.000000019 SOL/);
    const fallback=page.locator(`#${id} [data-mint="${mints[1]}"] .earnings-token-logo`);
    await fallback.scrollIntoViewIfNeeded();assert.equal(await fallback.textContent(),'F');assert.equal(await fallback.locator('img').count(),0);
    await row.locator('button').click();await page.waitForFunction(()=>window.claimedMints.length>0);
    assert.equal(await page.evaluate(()=>window.claimedMints.at(-1)),mints[0]);
   }
   assert.equal(await page.evaluate(()=>document.documentElement.scrollWidth<=innerWidth),true);
  }
  assert.deepEqual(errors,[]);
 }finally{await browser.close();await server.close();}
});
