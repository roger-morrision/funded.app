import test from 'node:test';
import assert from 'node:assert/strict';
import {readFile,mkdir} from 'node:fs/promises';
import {createServer} from 'vite';
import {chromium} from '@playwright/test';
const mint='So11111111111111111111111111111111111111112',wallet='11111111111111111111111111111111';

test('chat, Calls and Home show the receipt amount and entry MC for each buy without duplicate rows',async()=>{
 const server=await createServer({server:{host:'127.0.0.1',port:0},logLevel:'silent'});await server.listen();let browser;
 try{
  browser=await chromium.launch();
  const shell=await readFile(new URL('../index.html',import.meta.url),'utf8'),styles=[...shell.matchAll(/<link[^>]*rel="stylesheet"[^>]*>/g)].map(m=>m[0]).join('');
  const page=await browser.newPage(),errors=[];page.on('pageerror',e=>errors.push(e.message));
  await page.route('**/purchase-fixture',route=>route.fulfill({contentType:'text/html',body:`<meta name="viewport" content="width=device-width,initial-scale=1">${styles}<body class="page-route page-route-coin product-experience-style"><main id="main-content"><section id="coin-page" class="coin-page"><div id="coin-activity-list"></div></section><section id="callouts"><ul id="calls"></ul></section><section id="home-community"></section></main></body>`}));
  for(const width of [320,390,900,1280]){
   await page.setViewportSize({width,height:1000});await page.goto(`http://127.0.0.1:${server.httpServer.address().port}/purchase-fixture`);
   await page.evaluate(async({mint,wallet})=>{
    const {createCoinCommunityController}=await import('/src/app/controllers/coin-community.js');
    const {initializeCoinChat}=await import('/src/app/startup/coin-chat.js');
    const {calloutRowMarkup}=await import('/src/features/callouts/callouts.js');
    const {communityMessageMarkup}=await import('/src/features/home/community-panel.js');
    const {escapeHtml}=await import('/src/features/shared/display.js');
    const {mountMetricAccents}=await import('/src/features/experience/metric-accents.js');
    const {mountMetricMotion}=await import('/src/features/experience/metric-motion.js');
    const rows=[1,2,3].map(n=>({id:`chat_${String(n).repeat(24)}`,mint,author:wallet,text:'Just bought $TEST10.',createdAt:new Date(Date.now()+n*1000).toISOString(),
     callout:{marketCapSol:n*100,holdingPercent:1,purchase:{signature:String(n).repeat(88),solLamports:n===3?'1':String(n*100000000),marketCapSol:n*100},marketChangePercent:(400/(n*100)-1)*100}}));
    const app={connectedWalletAddress:wallet,coinChatState:{enabled:true},coinChatMessages:rows,coinActivity:{symbol:'TEST10'},
     coinSolUsdValues:{marketCap:400},coinSolUsdPrice:100,coinTradeEstimate:{mint,symbol:'TEST10'},EXPLORE_CLUSTER:'devnet',TOKEN_CHAT_MAX_LENGTH:280,
     readHiddenChatAuthors:()=>new Set(),escapeHtml,shortAddress:v=>v.slice(0,4),icon:()=>'',tokenChatSessionReady:()=>true,
     getCoinMintAddress:()=>mint,normalizeTokenChatText:v=>v,initProgramPicker(){},showToast:message=>{throw Error(message);},
     tokenChatRequest:async(_,payload)=>{window.lastPayload=payload;return{available:true,data:{message:rows[0],alreadyPosted:true}};}};
    Object.assign(app,createCoinCommunityController(app));app.renderCoinActivityTab=()=>app.renderCoinChat(document.querySelector('#coin-activity-list'));
    app.renderCoinActivityTab();initializeCoinChat(app);window.app=app;
    document.querySelector('#calls').innerHTML=rows.map(row=>calloutRowMarkup({...row,...row.callout,purchase:row.callout.purchase,calledMarketCapSol:row.callout.marketCapSol,currentMarketCapSol:400,peakMultiple:4,token:{symbol:'TEST10'}},{solUsd:100})).join('');
    document.querySelector('#home-community').innerHTML=rows.map(row=>communityMessageMarkup(row,{symbol:'TEST10'},100,wallet)).join('');
    mountMetricAccents();mountMetricMotion();
   },{mint,wallet});
   const pills=page.locator('.coin-community-message .callout-token-row');
   assert.match(await pills.nth(0).innerText(),/Bought\s+0\.01 SOL/);
   assert.match(await pills.nth(1).innerText(),/Bought\s+0\.20 SOL/);
   assert.match(await pills.nth(2).innerText(),/Bought\s+0\.10 SOL/);
   assert.match(await pills.nth(2).innerText(),/Entry MC\s+\$10\.00K/);
   assert.match(await pills.nth(0).innerText(),/Now MC\s+\$40\.00K/);
   for(const selector of ['#calls','#home-community'])assert.match(await page.locator(selector).innerText(),/0\.01 SOL/);
   const rounded=await page.evaluate(async()=>{
    const {purchasedSolText}=await import('/src/features/callouts/call-share.js');
    return [null,'0','10000000','10000001','1234567890','18446744073709551615'].map(purchasedSolText);
   });
   assert.deepEqual(rounded,['—','0.00 SOL','0.01 SOL','0.02 SOL','1.24 SOL','18446744073.71 SOL']);
   await page.locator('#coin-chat-input').fill('Just bought $TEST10.');await page.locator('#coin-chat-form button').click();
   assert.equal(await page.locator('[data-chat-message]').count(),3,'a retried message replaces its existing ID');
   await page.evaluate(async({mint,wallet})=>{
    const {showPostBuyCall}=await import('/src/features/callouts/post-buy-call.js');
    window.app.ensureCoinChatTab=()=>{};
    showPostBuyCall({mint,symbol:'TEST10',app:window.app,signature:'4'.repeat(88),author:wallet});
   },{mint,wallet});
   await page.getByRole('button',{name:'Call now',exact:true}).click();
   await page.waitForFunction(()=>window.lastPayload.purchaseSignature==='4'.repeat(88));
   assert.equal(await page.evaluate(()=>window.app.postBuyCallPurchase),null,'successful posting consumes the purchase intent');
   const layout=await page.evaluate(()=>({overflow:document.documentElement.scrollWidth>innerWidth,pills:[...document.querySelectorAll('.callout-token-row')].map(el=>({border:getComputedStyle(el).borderTopWidth,width:el.scrollWidth,client:el.clientWidth}))}));
   assert.equal(layout.overflow,false);assert(layout.pills.every(p=>p.border==='1px'&&p.width<=p.client+1));
   if(width===1280){await mkdir('tmp/purchase-call-render',{recursive:true});await page.screenshot({path:'tmp/purchase-call-render/desktop.png',fullPage:true});}
  }
  assert.deepEqual(errors,[]);
 }finally{await browser?.close();await server.close();}
});
