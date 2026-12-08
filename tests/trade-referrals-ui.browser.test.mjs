import test from 'node:test';
import assert from 'node:assert/strict';
import {readFile,mkdir,writeFile} from 'node:fs/promises';
import {createServer} from 'vite';
import {chromium} from '@playwright/test';

test('Referrals and Rewards display exact SOL and paired commissions through existing framed rows',async()=>{
 const server=await createServer({server:{host:'127.0.0.1',port:0},logLevel:'silent'});await server.listen();
 const browser=await chromium.launch();
 try{
  const index=await readFile(new URL('../index.html',import.meta.url),'utf8');
  const styles=[...index.matchAll(/<link\b[^>]*rel="stylesheet"[^>]*>/g)].map(match=>match[0]).join('');
  const page=await browser.newPage();const errors=[];page.on('pageerror',error=>errors.push(error.message));
  await page.route('**/referral-fixture',route=>route.fulfill({contentType:'text/html',body:`<meta name="viewport" content="width=device-width,initial-scale=1">${styles}<body class="page-route page-route-referrals product-experience-style"><main id="main-content"><section id="referral-command-center"><div id="referral-claim-center" class="referral-dashboard"></div></section><section id="payments" class="section-block x-claim-page"><div id="referral-claim-panel" class="panel action-panel earnings-claim-panel"></div></section></main>`}));
  await page.goto(`http://127.0.0.1:${server.httpServer.address().port}/referral-fixture`);
  await page.evaluate(async()=>{
   const {renderReferralEarnings,summarizeReferralEarnings}=await import('/src/features/referrals/claim-all.js');
   const {tradeReferralSolClaims,tradeReferralPairedCoins,applyTradeReferralMetricRoles}=await import('/src/features/fees/trade-referrals-client.js');
   const {renderEarningsPanel}=await import('/src/features/shared/earnings-panel.js');
   const {lamportsToSol}=await import('/src/features/shared/claim-all-loop.js');
   const {mountMetricAccents}=await import('/src/features/experience/metric-accents.js');
   const {mountMetricMotion}=await import('/src/features/experience/metric-motion.js');
   const base={source:'app-trade-fee',mint:'33NPS7SsXjrY81c3dmKj1y8PFPtNLr3foCnZ3kJJFZzf',level:1,status:'claimable'};
   const data={claims:[{...base,quoteId:'sol',asset:'SOL',quoteMint:'So11111111111111111111111111111111111111112',quoteDecimals:9,amountRaw:'1'},
     {...base,quoteId:'token',asset:'USDC',quoteMint:'4zMMC9srt5Ri5X14GAgXhaHii3GnPAEERYPJgZJDncDU',quoteDecimals:6,amountRaw:'2500001'}]};
   const summary=summarizeReferralEarnings(tradeReferralSolClaims(data)),paired=tradeReferralPairedCoins(data);
   renderReferralEarnings(document.querySelector('#referral-claim-center'),summary,{format:lamportsToSol,paired,onClaimAll:()=>{},onClaimCoin:()=>{}});
   renderEarningsPanel(document.querySelector('#referral-claim-panel'),{title:'Referral bonus',summary,paired,protectAmounts:true,claimLabel:'Claim all referral bonus',onClaim:()=>{},onClaimCoin:()=>{}});
   applyTradeReferralMetricRoles(document.querySelector('#referral-claim-panel'));
   const receipt=document.createElement('div');receipt.className='referral-ledger-row';
   receipt.innerHTML='<b id="trade-referral-receipt-amount" data-trade-referral-amount data-metric-value>0.000000001 SOL</b>';
   document.querySelector('#referral-claim-center').append(receipt);
   applyTradeReferralMetricRoles(document.querySelector('#referral-claim-center'));
   mountMetricAccents();mountMetricMotion();
  });
  const states=[];
  for(const width of [320,390,900,1280]){
   await page.setViewportSize({width,height:1000});
   for(const selector of ['#referral-claim-center','#referral-claim-panel']){
    const panel=page.locator(selector);assert.match(await panel.textContent(),/0\.000000001 SOL/);assert.match(await panel.textContent(),/2\.500001 USDC/);
    assert.equal(await panel.locator('strong').first().evaluate(node=>getComputedStyle(node).color),'rgb(245, 196, 81)');
    assert.equal(await panel.locator('button').first().isEnabled(),true);
    assert.equal(await panel.locator('button .payout-asset-amount').first().evaluate(node=>getComputedStyle(node).color===getComputedStyle(node.closest('button')).color),true);
    states.push(await panel.evaluate(node=>{const row=node.querySelector('.referral-ledger-row'),metric=node.querySelector('strong');return {id:node.id,width:innerWidth,metricColor:getComputedStyle(metric).color,border:getComputedStyle(row).borderBottomWidth,overflow:document.documentElement.scrollWidth>innerWidth};}));
   }
   assert.equal(await page.evaluate(()=>document.documentElement.scrollWidth<=innerWidth),true);
  }
  for(const selector of ['#referral-claim-center','#referral-claim-panel']){
   await page.locator(selector).locator('button').first().click();
   await page.waitForFunction(selector=>!document.querySelector(selector).querySelector('button').disabled,selector);
   assert.equal(await page.locator(selector).locator('button .payout-asset-amount').count()>=2,true);
  }
  for(const width of [320,390])for(const enlarged of [false,true]){
   await page.setViewportSize({width,height:1000});
   await page.evaluate(enlarged=>document.documentElement.style.fontSize=enlarged?'20px':'16px',enlarged);
   for(const selector of ['#referral-claim-center','#referral-claim-panel']){
    const amounts=await page.locator(`${selector} .payout-asset-amount`).evaluateAll(nodes=>nodes.map(node=>{
      const range=document.createRange();range.selectNodeContents(node);
      return {text:node.textContent,lines:range.getClientRects().length,font:parseFloat(getComputedStyle(node).fontSize),width:node.getBoundingClientRect().width};
    }));
    assert.ok(amounts.length>=6,`${selector} exposes individual amount and unit groups`);
    for(const amount of amounts){assert.equal(amount.lines,1,`${amount.text} must stay on one line`);assert.ok(amount.font>=(enlarged?16:13),`${amount.text} remains readable`);}
    states.push({id:selector,width,enlarged,amounts});
   }
   assert.equal(await page.evaluate(()=>document.documentElement.scrollWidth<=innerWidth),true);
   if(width===320&&enlarged){await mkdir('tmp/trade-referrals-ui',{recursive:true});await page.screenshot({path:'tmp/trade-referrals-ui/mobile-enlarged-320.png',fullPage:true});}
  }
  await page.evaluate(()=>document.documentElement.style.fontSize='16px');
  const summaryAmount=page.locator('#referral-claim-center .payout-summary-totals .payout-asset-amount').first();await summaryAmount.scrollIntoViewIfNeeded();
  await summaryAmount.evaluate(node=>node.textContent='0.000000002 SOL');
  await page.waitForFunction(()=>document.querySelector('#referral-claim-center .payout-summary-totals .payout-asset-amount').hasAttribute('data-metric-frame'));
  assert.equal(await summaryAmount.evaluate(node=>getComputedStyle(node,'::after').color),'rgb(245, 196, 81)');
  await page.waitForFunction(()=>!document.querySelector('#referral-claim-center .payout-summary-totals .payout-asset-amount').hasAttribute('data-metric-frame'));
  assert.equal(await summaryAmount.evaluate(node=>getComputedStyle(node).color),'rgb(245, 196, 81)');
  const amount=page.locator('#trade-referral-receipt-amount');await amount.scrollIntoViewIfNeeded();
  await amount.evaluate(node=>node.textContent='0.000000002 SOL');
  await page.waitForFunction(()=>document.querySelector('#trade-referral-receipt-amount').hasAttribute('data-metric-frame'));
  assert.equal(await amount.evaluate(node=>getComputedStyle(node,'::after').color),'rgb(245, 196, 81)');
  await page.waitForFunction(()=>!document.querySelector('#trade-referral-receipt-amount').hasAttribute('data-metric-frame'));
  assert.equal(await amount.evaluate(node=>getComputedStyle(node).color),'rgb(245, 196, 81)');
  await page.emulateMedia({reducedMotion:'reduce'});await amount.evaluate(node=>node.textContent='0.000000003 SOL');
  await summaryAmount.evaluate(node=>node.textContent='0.000000001 SOL');
  await page.waitForTimeout(50);assert.equal(await amount.getAttribute('data-metric-frame'),null);
  await mkdir('tmp/trade-referrals-ui',{recursive:true});
  await writeFile('tmp/trade-referrals-ui/computed-styles.json',JSON.stringify(states,null,2));
  await page.setViewportSize({width:390,height:1000});await page.evaluate(()=>scrollTo(0,0));await page.waitForTimeout(100);
  await page.screenshot({path:'tmp/trade-referrals-ui/mobile.png',fullPage:true});
  assert.deepEqual(errors,[]);
 }finally{await browser.close();await server.close();}
});
