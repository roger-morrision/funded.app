import test from 'node:test';
import assert from 'node:assert/strict';
import {readFile} from 'node:fs/promises';
import {createServer} from 'vite';
import {chromium} from '@playwright/test';
const wallet='8ZCtLWxvBGwniEgybr1k89wS9NSaKrgxF4kPDvGvn1Wk',mint='33NPS7SsXjrY81c3dmKj1y8PFPtNLr3foCnZ3kJJFZzf';
test('Calls author avatar and wallet navigate independently from the entire token pill and reactions',async()=>{
 const server=await createServer({server:{host:'127.0.0.1',port:0},logLevel:'silent'});await server.listen();const browser=await chromium.launch();
 try{
  const index=await readFile(new URL('../index.html',import.meta.url),'utf8'),styles=[...index.matchAll(/<link\b[^>]*rel="stylesheet"[^>]*>/g)].map(m=>m[0]).join('');
  const page=await browser.newPage(),errors=[];page.on('pageerror',error=>errors.push(error.message));
  await page.route('**/calls-fixture',route=>route.fulfill({contentType:'text/html',body:`<meta name="viewport" content="width=device-width,initial-scale=1">${styles}<body class="page-route page-route-callouts product-experience-style"><main id="main-content"><div id="leaderboard"></div></main>`}));
  await page.route('**/api/tokens/**/logo',route=>route.fulfill({status:404,body:''}));
  for(const routePattern of ['**/wallet/*','**/token/*'])await page.route(routePattern,route=>route.fulfill({contentType:'text/html',body:'<h1>Navigation destination</h1>'}));
  for(const width of [320,390,1280]){
   await page.setViewportSize({width,height:1100});await page.goto(`http://127.0.0.1:${server.httpServer.address().port}/calls-fixture`);
   await page.evaluate(async({wallet,mint})=>{
    const {mountCalloutsPage}=await import('/src/features/callouts/page-markup.js'),{mountCallouts,calloutRowMarkup}=await import('/src/features/callouts/callouts.js');mountCalloutsPage();
    const row={id:'call-fixture',author:wallet,mint,text:'Community token call',createdAt:new Date().toISOString(),token:{symbol:'TEST7',name:'Test token'},calledMarketCapSol:1,currentMarketCapSol:2,holdingPercent:1,peakMultiple:2};
    window.navigations=[];window.reactions=[];
    document.addEventListener('click',event=>{const link=event.target.closest('a');if(link){window.navigations.push(link.getAttribute('href'));if(window.captureNavigation!==false)event.preventDefault();}});
    window.invalidAuthorMarkup=calloutRowMarkup({...row,author:'javascript:invalid'});
    mountCallouts({apiRequest:async()=>({available:true,data:{callouts:[row],topCallers:[{author:wallet,calls:3,avgMultiple:2,ranked:true,hitRate:1}],serverTime:new Date().toISOString()}}),
     tokenChatRequest:async(...args)=>{window.reactions.push(args[0]);return {available:true,data:{liked:true,likeCount:1}};},assets:[],coinSolUsdPrice:100});
   },{wallet,mint});
   const card=page.locator('[data-callouts-list="latest"] .callout-card');await card.waitFor();
   const avatar=card.locator('a.callout-avatar'),author=card.locator('a.callout-author'),pill=card.locator('a.callout-token-row');
   assert.equal(await avatar.count(),1);assert.equal(await avatar.getAttribute('href'),`/wallet/${wallet}`);assert.match(await avatar.getAttribute('aria-label'),/View wallet/);
   assert.equal(await author.getAttribute('href'),`/wallet/${wallet}`);assert.equal(await card.locator('a a').count(),0);
   await avatar.click();await author.focus();await author.press('Enter');
   for(const target of [pill.locator('strong'),pill.locator('.callout-chevron'),pill])await target.click();
   await pill.focus();await pill.press('Enter');
   assert.deepEqual(await page.evaluate(()=>window.navigations),[`/wallet/${wallet}`,`/wallet/${wallet}`,...Array(4).fill(`/token/${mint}`)]);
   await card.locator('[data-like-call]').click();assert.deepEqual(await page.evaluate(()=>window.reactions),['like']);
   assert.equal(await page.evaluate(()=>window.navigations.length),6);
   assert.equal(await card.locator('[data-comment-call]').count(),1);assert.equal(await card.locator('[data-share-call]').count(),1);
   assert.equal(await page.evaluate(()=>{const el=document.createElement('div');el.innerHTML=window.invalidAuthorMarkup;return el.querySelectorAll('a.callout-avatar,a.callout-author').length;}),0);
   assert.equal(await page.evaluate(()=>document.documentElement.scrollWidth<=innerWidth),true);
   await page.evaluate(()=>window.captureNavigation=false);
   if(width===320)await avatar.click();else if(width===390)await pill.locator('.callout-chevron').click();else{await author.focus();await author.press('Enter');}
   await page.waitForURL(`**/${width===390?'token/'+mint:'wallet/'+wallet}`);
  }
  assert.deepEqual(errors,[]);
 }finally{await browser.close();await server.close();}
});
