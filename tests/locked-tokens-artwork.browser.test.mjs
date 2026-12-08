import test from 'node:test';
import assert from 'node:assert/strict';
import {readFile,mkdir} from 'node:fs/promises';
import {createServer} from 'vite';
import {chromium} from '@playwright/test';

test('locked developer tokens retain logo, exact allocation and truthful accessible status across mobile table scrolling',async()=>{
 const server=await createServer({server:{host:'127.0.0.1',port:0},logLevel:'silent'});await server.listen();
 const browser=await chromium.launch();
 try{
  const index=await readFile(new URL('../index.html',import.meta.url),'utf8');
  const styles=[...index.matchAll(/<link\b[^>]*rel="stylesheet"[^>]*>/g)].map(match=>match[0]).join('');
  const page=await browser.newPage({viewport:{width:320,height:1000}}),errors=[];
  page.on('pageerror',error=>errors.push(error.message));
  await page.route('**/locks-fixture',route=>route.fulfill({contentType:'text/html',body:`<meta name="viewport" content="width=device-width,initial-scale=1">${styles}<body class="page-route page-route-my-launches product-experience-style"><main id="main-content"><section id="my-launches" class="role-workspace section-block"><div class="portfolio-dashboard panel"><div class="portfolio-view-tabs" role="tablist"></div></div></section></main>`}));
  await page.route('**/fixtures/lock-logo.svg',route=>route.fulfill({contentType:'image/svg+xml',body:'<svg xmlns="http://www.w3.org/2000/svg" width="64" height="64"><circle cx="32" cy="32" r="30" fill="gold"/></svg>'}));
  await page.route('**/devnet-images/**',route=>route.fulfill({status:404,body:''}));
  await page.goto(`http://127.0.0.1:${server.httpServer.address().port}/locks-fixture`);
  await page.evaluate(async()=>{
   const {mountLockedTokens}=await import('/src/features/portfolio/locked-tokens.js');
   const mints=['33NPS7SsXjrY81c3dmKj1y8PFPtNLr3foCnZ3kJJFZzf','So11111111111111111111111111111111111111112'];
   const launches=mints.map((mint,i)=>({mint,symbol:i?'TEST5':'TEST1',name:i?'Fallback developer token':'Creator developer token',imageUri:i?null:'/fixtures/lock-logo.svg',
    onchainVerified:true,cluster:'devnet',creatorWallet:'creator-wallet',developerTokenLock:{verified:true,amount:'7038692453943',decimals:6,unlockAt:1800000000,status:'locked'}}));
   const app={connectedWalletAddress:'creator-wallet',EXPLORE_CLUSTER:'devnet',verifiedLaunchPoliciesStatus:'ready',verifiedLaunchPolicies:launches,
    createRoutePoller:()=>{},requestedPageRoute:()=> 'my-launches',apiRequest:async path=>({available:true,data:{mint:mints[0],cluster:'devnet',creatorWallet:'creator-wallet',
     tokenLock:{...launches[0].developerTokenLock,verified:true,status:'locked'}}})};
   window.lockView=mountLockedTokens(app);window.lockView.panel.hidden=false;await window.lockView.load();
  });
  const table=page.locator('.portfolio-lock-table'),rows=table.locator('tbody tr'),first=rows.nth(0),fallback=rows.nth(1);
  for(const width of [320,390,900,1280]){
   await page.setViewportSize({width,height:1000});
   const wrap=page.locator('.portfolio-lock-table-wrap');await wrap.evaluate(node=>node.scrollLeft=0);
   const logo=first.locator('.portfolio-token-avatar');await logo.waitFor({timeout:2000});await logo.scrollIntoViewIfNeeded();await logo.locator('img').waitFor({timeout:5000});
   assert.equal(await logo.getAttribute('aria-hidden'),'true');assert.equal(await logo.locator('img').getAttribute('alt'),'');
   assert.equal(await first.locator('td').first().locator('a').textContent(),'TEST1');
   assert.match(await first.locator('td').first().locator('a').getAttribute('href'),/\/token\/33NPS7Ss/);
   assert.equal(await fallback.locator('.portfolio-token-avatar').textContent(),'T');
   assert.equal(await first.locator('.portfolio-lock-amount').textContent(),'7,038,692.453943');
   assert.equal(await first.locator('.portfolio-lock-status').getAttribute('data-state'),'locked');
   assert.equal(await fallback.locator('.portfolio-lock-status').getAttribute('data-state'),'unavailable');
   assert.match(await fallback.locator('.portfolio-lock-status').textContent(),/Verification unavailable/);
   assert.deepEqual(await logo.evaluate(node=>({width:node.getBoundingClientRect().width,height:node.getBoundingClientRect().height,fit:getComputedStyle(node.querySelector('img')).objectFit})),{width:32,height:32,fit:'contain'});
   for(const cell of [first.locator('.portfolio-lock-amount'),fallback.locator('.portfolio-lock-status')]){
    await cell.scrollIntoViewIfNeeded();assert.equal(await cell.evaluate(node=>{const r=node.getBoundingClientRect(),w=node.closest('.portfolio-lock-table-wrap').getBoundingClientRect();return r.left>=w.left-1&&r.right<=w.right+1;}),true);
   }
   const date=first.locator('time');await date.scrollIntoViewIfNeeded();assert.equal(await date.isVisible(),true);assert.equal(await date.getAttribute('datetime'),'2027-01-15T08:00:00.000Z');
   assert.equal(await date.evaluate(node=>{const r=node.getBoundingClientRect(),w=node.closest('.portfolio-lock-table-wrap').getBoundingClientRect();return r.left>=w.left-1&&r.right<=w.right+1;}),true);
   assert.equal(await wrap.getAttribute('tabindex'),'0');assert.equal(await page.evaluate(()=>document.documentElement.scrollWidth<=innerWidth),true);
   if(width===390){await wrap.evaluate(node=>node.scrollLeft=0);await mkdir('tmp/locked-token-artwork',{recursive:true});await page.screenshot({path:'tmp/locked-token-artwork/mobile-390.png',fullPage:true});}
  }
  assert.deepEqual(errors,[]);
 }finally{await browser.close();await server.close();}
});
