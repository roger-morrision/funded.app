import test from 'node:test';
import assert from 'node:assert/strict';
import {readFile,mkdir} from 'node:fs/promises';
import {createServer} from 'vite';
import {chromium} from '@playwright/test';
const mint='So11111111111111111111111111111111111111112',wallet='11111111111111111111111111111111';

test('mounted Home, Calls columns and filters, and shared banners retain per-purchase metrics',async()=>{
 const server=await createServer({server:{host:'127.0.0.1',port:0},logLevel:'silent'});await server.listen();let browser;
 try{
  browser=await chromium.launch();const page=await browser.newPage(),errors=[];page.on('pageerror',e=>errors.push(e.message));
  const shell=await readFile(new URL('../index.html',import.meta.url),'utf8');
  const styles=[...shell.matchAll(/<link[^>]*rel="stylesheet"[^>]*>/g)].map(m=>m[0]).join('');
  await page.route('**/call-coverage*',route=>route.fulfill({contentType:'text/html',body:`<meta name="viewport" content="width=device-width,initial-scale=1">${styles}<body class="page-route page-route-overview product-experience-style"><main id="main-content"><div class="home-launch-board"></div><section id="leaderboard"></section><canvas id="banner"></canvas></main></body>`}));
  for(const width of [320,390,900,1280]){
   await page.setViewportSize({width,height:1000});await page.goto(`http://127.0.0.1:${server.httpServer.address().port}/call-coverage?calls.token=${mint}`);
   await page.evaluate(async({mint,wallet})=>{
    const {mountCalloutsPage}=await import('/src/features/callouts/page-markup.js');
    const {mountCallouts}=await import('/src/features/callouts/callouts.js');
    const {mountHomeCommunity}=await import('/src/features/home/community-panel.js');
    const {mountMetricAccents}=await import('/src/features/experience/metric-accents.js');
    const {mountMetricMotion}=await import('/src/features/experience/metric-motion.js');
    const purchase={signature:'3'.repeat(88),solLamports:'100000000',marketCapSol:100};
    const call={id:'chat_111111111111111111111111',mint,author:wallet,text:'Just bought $TEST10.',createdAt:new Date().toISOString(),
     purchase,calledMarketCapSol:100,currentMarketCapSol:400,peakMultiple:4,holdingPercent:1,token:{symbol:'TEST10'}};
    const app={connectedWalletAddress:wallet,coinSolUsdPrice:100,assets:[{address:mint,symbol:'TEST10'}],
     apiRequest:async path=>({available:true,data:path==='/api/callouts'?{callouts:[call],topCallers:[{author:wallet,calls:3,avgMultiple:4,bestMultiple:4,hitRate:1,ranked:true}],serverTime:new Date().toISOString()}
      :{messages:[{...call,callout:{marketCapSol:100,currentMarketCapSol:call.currentMarketCapSol,holdingPercent:1,purchase}}]}})};
    mountHomeCommunity(app);mountCalloutsPage();mountCallouts(app);mountMetricAccents();mountMetricMotion();window.coverageCall=call;
   },{mint,wallet});
   const assertMetrics=async selector=>{
    const text=await page.locator(selector).innerText();assert.match(text,/Bought\s+0\.10 SOL/);assert.match(text,/Entry MC\s+\$10\.00K/);
    assert.match(text,/Now MC\s+\$40\.00K/);assert.match(text,/Est\. P&L\s+\+\$30\.00 \(\+300\.00%\)/);
   };
   await page.waitForSelector('#home-community .home-call-card');await assertMetrics('#home-community');
   await page.evaluate(()=>{document.body.classList.replace('page-route-overview','page-route-callouts');dispatchEvent(new Event('hashchange'));});
   await page.waitForSelector('[data-callouts-list="latest"] .callout-card',{state:'attached'});
   for(const column of ['latest','top','conviction']){
    const tab=page.locator(`[data-callouts-tab="${column}"]`);if(await tab.isVisible())await tab.click();
    await assertMetrics(`[data-callouts-list="${column}"]`);
   }
   for(const filter of ['hot','mine','all']){await page.locator(`[data-callouts-filter="${filter}"]`).click();await assertMetrics('[data-callouts-list="conviction"]');}
   await page.locator('[data-callouts-list="conviction"] [data-callout-author]').click();await assertMetrics('[data-callouts-list="conviction"]');
   await page.locator('#callouts-author-filter').click();
   await page.locator('#callouts-token-filter').click();await assertMetrics('[data-callouts-list="conviction"]');
   const share=await page.evaluate(async()=>{
    const {callFigures,callShareText}=await import('/src/features/callouts/call-share.js');
    const {drawCalloutCard}=await import('/share-tools.js');
    const call=window.coverageCall,figures=callFigures({calledCapSol:100,currentCapSol:400,holdingPercent:99,solUsd:100,purchase:call.purchase});
    const canvas=document.querySelector('#banner'),ctx=canvas.getContext('2d'),fill=ctx.fillText.bind(ctx),banners=[];
    ctx.fillText=(text,...args)=>{banners.at(-1).push(String(text));return fill(text,...args);};
    for(const format of ['wide','square']){banners.push([]);drawCalloutCard(canvas,{kind:'callout',verified:true,mint:call.mint,symbol:'TEST10',text:call.text,caller:call.author,figures},{format});}
    canvas.style.maxWidth='100%';canvas.style.height='auto';
    return {banners,text:callShareText({symbol:'TEST10',text:call.text,figures,own:true})};
   });
   for(const text of share.banners){
    for(const expected of ['Bought','0.10 SOL','Entry MC','$10.00K','Now MC','$40.00K','Est. P&L','+$30.00 (+300.00%)'])assert(text.includes(expected),`banner missing ${expected}`);
    assert(!text.includes('Hold P&L'));assert(!text.includes('Hold'));
   }
   assert.match(share.text,/Bought 0\.10 SOL/);assert.match(share.text,/Est\. P&L \+\$30\.00 \(\+300\.00%\)/);
   await page.evaluate(()=>{window.coverageCall.currentMarketCapSol=200;document.body.classList.replace('page-route-callouts','page-route-overview');dispatchEvent(new Event('hashchange'));});
   await page.waitForFunction(()=>document.querySelector('#home-community').textContent.includes('+$10.00 (+100.00%)'));
   await page.evaluate(()=>{document.body.classList.replace('page-route-overview','page-route-callouts');dispatchEvent(new Event('hashchange'));});
   await page.waitForFunction(()=>document.querySelector('[data-callouts-list="latest"]').textContent.includes('+$10.00 (+100.00%)'));
   for(const column of ['latest','top','conviction'])assert.match(await page.locator(`[data-callouts-list="${column}"]`).textContent(),/\+\$10\.00 \(\+100\.00%\)/);
   assert.equal(await page.evaluate(()=>document.documentElement.scrollWidth>innerWidth),false);
   if(width===1280){await mkdir('tmp/call-ui-coverage',{recursive:true});await page.locator('#banner').screenshot({path:'tmp/call-ui-coverage/share-square.png'});}
  }
  assert.deepEqual(errors,[]);
 }finally{await browser?.close();await server.close();}
});
