import test from 'node:test';
import assert from 'node:assert/strict';
import {readFile} from 'node:fs/promises';
import {createServer} from 'vite';
import {chromium,expect} from '@playwright/test';

for(const early of [false,true])test(`creator claims stay in Creator fees with X closed when loaded ${early?'before':'after'} the workspace`,async()=>{
 const server=await createServer({server:{host:'127.0.0.1',port:0},logLevel:'silent'});await server.listen();
 const browser=await chromium.launch();
 try{
  const page=await browser.newPage(),index=await readFile(new URL('../index.html',import.meta.url),'utf8');
  const styles=[...index.matchAll(/<link\b[^>]*rel="stylesheet"[^>]*>/g)].map(m=>m[0]).join('');
  await page.route('**/creator-location-fixture',route=>route.fulfill({contentType:'text/html',body:`<meta name="viewport" content="width=device-width,initial-scale=1">${styles}<body class="page-route page-route-payments product-experience-style"><main id="main-content" class="main-content"><section id="payments" class="section-block x-claim-page"><div id="x-claim-panel"><h3>X rewards</h3><p>Sign in with X</p></div><div class="x-claim-activity"></div></section><section data-automatic-rewards></section></main>`}));
  await page.goto(`http://127.0.0.1:${server.httpServer.address().port}/creator-location-fixture#rewards`);
  await page.evaluate(async early=>{
   globalThis.Buffer=(await import('/node_modules/.vite/deps/buffer.js')).default.Buffer;globalThis.global=globalThis;
   const wallet='2actLkm7XNzh9d5cEt4VqkbA8Hgmdj6sfsMM8KexKZrP',mint='C5JFX2W3YtLDmiZeUTcYjfLqXPWmW2GZZC5fbxv7ut64';
   document.documentElement.dataset.connectedWallet=wallet;
   window.creatorApp={captureWalletSession:()=>({address:wallet}),isWalletSessionCurrent:()=>true,
    apiRequest:async path=>({available:true,data:{wallet,claims:path.startsWith('/api/creator-claims')?[{mint,status:'claimable',amountLamports:'2448848',collectionSignature:'2'.repeat(88)}]:[],coins:{[mint]:{symbol:'TEST1'}}}})};
   const{refreshCreatorClaimPanel}=await import('/src/features/fees/creator-claim-all.js');window.refreshCreator=()=>refreshCreatorClaimPanel(window.creatorApp);
   if(early)await window.refreshCreator();
   (await import('/src/features/workspace/rewards.js')).rewards();
   if(!early)await window.refreshCreator();
   (await import('/src/features/experience/metric-accents.js')).mountMetricAccents();
   (await import('/src/features/experience/metric-motion.js')).mountMetricMotion();
  },early);
  assert.equal(await page.locator('#rewards-row-creator #creator-claim-panel').count(),1);
  await page.locator('#rewards-row-creator > summary').click();
  const claim=page.getByRole('button',{name:'Claim 0.002448848 SOL',exact:true});await expect(claim).toBeVisible();await expect(claim).toBeEnabled();
  assert.equal(await page.locator('#rewards-row-x').getAttribute('open'),null);
  assert.equal(await page.locator('#rewards-row-x #creator-claim-panel').count(),0);
  for(const width of [320,390,900,1280]){
   await page.setViewportSize({width,height:1000});
   assert.equal(await page.evaluate(()=>document.documentElement.scrollWidth<=innerWidth),true);
   assert.equal(await page.locator('#creator-claim-panel').evaluate(el=>[...el.querySelectorAll('strong,small,button')].some(x=>x.scrollWidth>x.clientWidth+1)),false);
  }
  await page.evaluate(()=>window.refreshCreator());assert.equal(await page.locator('#rewards-row-creator #creator-claim-panel').count(),1);
  await expect(claim).toBeVisible();
 }finally{await browser.close();await server.close();}
});
