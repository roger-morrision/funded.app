import test from 'node:test';
import assert from 'node:assert/strict';
import {readFile} from 'node:fs/promises';
import {chromium,expect} from '@playwright/test';
import {createServer} from 'vite';

test('Rewards resumes the retained trade claim only on explicit action without a wallet transaction prompt',async t=>{
 const server=await createServer({cacheDir:'tmp/vite-trade-resume',server:{host:'127.0.0.1',port:0},logLevel:'silent'});
 t.after(()=>server.close());await server.listen();
 const browser=await chromium.launch();t.after(()=>browser.close());const page=await browser.newPage();
 const shell=await readFile(new URL('../index.html',import.meta.url),'utf8');
 const styles=[...shell.matchAll(/<link[^>]*rel="stylesheet"[^>]*>/g)].map(match=>match[0]).join('\n');
 await page.route('**/resume-fixture',route=>route.fulfill({contentType:'text/html',body:`<meta name="viewport" content="width=device-width,initial-scale=1">${styles}<body class="page-route page-route-payments product-experience-style"><main id="main-content"><section class="section-block x-claim-page" id="payments"><div id="creator-claim-panel"></div></section></main></body>`}));
 await page.goto(`http://127.0.0.1:${server.httpServer.address().port}/resume-fixture`);
 await page.evaluate(async()=>{
  const {refreshReferralClaimPanel}=await import('/src/features/referrals/claim-all.js');
  const wallet='4'.repeat(44),mint='3'.repeat(44),signature='5'.repeat(87),session={address:wallet};
  window.posts=[];window.prompts=0;window.toasts=[];window.current=true;
  let paid=false;
  const row={source:'app-trade-fee',status:'resume-ready',quoteId:'saved-quote',level:2,mint,recipient:wallet,wallet,
   asset:'SOL',quoteMint:'So11111111111111111111111111111111111111112',quoteDecimals:9,
   amountRaw:'123',amountLamports:'123',signature,payoutSignature:signature};
  const app={APP_CLUSTER:'devnet',serviceFeeConfig:{tradeReferrals:{claimsEnabled:true}},
   captureWalletSession:()=>session,isWalletSessionCurrent:()=>window.current,
   assertWalletSessionCurrent(){if(!window.current)throw Error('Wallet changed');},
   walletSignIn:{ensure:async()=>true},provider:{signTransaction(){window.prompts++;throw Error('Unexpected wallet prompt');}},
   showToast:message=>window.toasts.push(message),
   async apiRequest(path,options){
    if(path.startsWith('/api/trade-referrals/claims?'))return {available:true,data:{wallet,claims:[{...row,status:paid?'paid':row.status}]}};
    if(path.startsWith('/api/paired-claims?')||path.startsWith('/api/referral-claims?'))return {available:true,data:{wallet,claims:[],coins:{}}};
    window.posts.push({path,options});paid=true;return {available:true,data:{...row,status:'finalized',balanceDeltaVerified:true}};
   }};
  window.refresh=()=>refreshReferralClaimPanel(app,{document});await window.refresh();
  const {mountMetricAccents}=await import('/src/features/experience/metric-accents.js');
  const {mountMetricMotion}=await import('/src/features/experience/metric-motion.js');
  mountMetricAccents();mountMetricMotion();
 });
 const button=page.getByRole('button',{name:'Resume saved claim',exact:true});await expect(button).toBeVisible();
 assert.deepEqual(await page.evaluate(()=>window.posts),[]);
 for(const width of [320,390,900,1280]){
  await page.setViewportSize({width,height:900});
  const actual=await button.evaluate(node=>({height:node.getBoundingClientRect().height,
   overflow:document.documentElement.scrollWidth>innerWidth,
   borders:['Top','Right','Bottom','Left'].map(side=>getComputedStyle(node.closest('.panel'))['border'+side+'Style']),
   amountColor:getComputedStyle(node.closest('.referral-ledger-row').querySelector('.payout-asset-amount')).color,
   metricColor:getComputedStyle(document.querySelector('.payout-summary-totals .payout-asset-amount')).color}));
  assert(actual.height>=44);assert.equal(actual.overflow,false);assert.deepEqual(actual.borders,['solid','solid','solid','solid']);
  assert.equal(actual.amountColor,actual.metricColor);
 }
 await page.screenshot({path:'tmp/devnet-trade-resume-1280.png',fullPage:true});
 await page.evaluate(()=>{window.current=false;});await button.click();
 assert.deepEqual(await page.evaluate(()=>window.posts),[]);
 await page.evaluate(()=>{window.current=true;});
 await button.click();await expect(button).toHaveCount(0);
 assert.deepEqual(await page.evaluate(()=>window.posts.map(({path,options})=>({path,method:options.method,body:options.body}))),
  [{path:'/api/trade-referrals/claims/saved-quote/2',method:'POST',body:{resumeSignature:'5'.repeat(87)}}]);
 assert.equal(await page.evaluate(()=>window.prompts),0);
 assert.match(await page.evaluate(()=>window.toasts.join(' ')),/verified/);
});
