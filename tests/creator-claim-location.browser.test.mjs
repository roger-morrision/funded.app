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

for(const lateWallet of [false,true])test(`cold Rewards mounts wallet claims independently of disconnected X (${lateWallet?'wallet restored later':'wallet already restored'})`,async()=>{
 const server=await createServer({server:{host:'127.0.0.1',port:0},logLevel:'silent'});await server.listen();
 const browser=await chromium.launch();
 try{
  const page=await browser.newPage(),index=await readFile(new URL('../index.html',import.meta.url),'utf8');
  const styles=[...index.matchAll(/<link\b[^>]*rel="stylesheet"[^>]*>/g)].map(m=>m[0]).join('');
  await page.route('**/creator-cold-fixture',route=>route.fulfill({contentType:'text/html',body:`<meta name="viewport" content="width=device-width,initial-scale=1">${styles}<body class="page-route page-route-payments product-experience-style"><main id="main-content" class="main-content"><section id="payments" class="section-block x-claim-page"><div id="x-claim-panel"><button id="x-sign-in">Sign in with X</button><p id="x-identity-status"></p><div id="sol-claim-list"></div></div><div class="x-claim-activity"></div></section><section data-automatic-rewards></section></main>`}));
  await page.goto(`http://127.0.0.1:${server.httpServer.address().port}/creator-cold-fixture#rewards`);
  await page.evaluate(async lateWallet=>{
   globalThis.Buffer=(await import('/node_modules/.vite/deps/buffer.js')).default.Buffer;globalThis.global=globalThis;
   const wallet='2actLkm7XNzh9d5cEt4VqkbA8Hgmdj6sfsMM8KexKZrP',mint='C5JFX2W3YtLDmiZeUTcYjfLqXPWmW2GZZC5fbxv7ut64';
   let session=lateWallet?null:{address:wallet},signedIn=false;
   window.creatorRequests=[];
   const identity=await import('/src/features/rewards/x-claim-controller.js');
   const app=window.creatorApp={captureWalletSession:()=>session,isWalletSessionCurrent:s=>s===session,
    loadXIdentityFeature:identity.loadXIdentity,renderXClaimSummaryFeature:()=>{},syncXClaimFlow:()=>{},resetSolClaimStatus:()=>{},
    watchlistSync:{setIdentity:async()=>{}},restoreWalletFavorites:async()=>false,updateClaimBindingReview:()=>{},
    ensureReferralSession:async()=>{signedIn=true;return true;},
    apiRequest:async path=>{
     window.creatorRequests.push(path);
     if(path==='/api/x/me')return {available:true,data:{authenticated:false,configured:true}};
     if(path==='/api/x-fee/claims')throw Error('Wallet rewards must not request X claims');
     if(!signedIn)throw Object.assign(Error('Sign in required'),{status:401});
     return {available:true,data:{wallet,claims:path.startsWith('/api/creator-claims')?[{mint,status:'claimable',amountLamports:'2448848',collectionSignature:'2'.repeat(88)}]:[],coins:{[mint]:{symbol:'TEST1'}}}};
    }};
   Object.assign(app,(await import('/src/app/controllers/reward-identity.js')).createRewardIdentityController(app));
   const {initializeRewardIdentity}=await import('/src/app/startup/reward-identity.js');
   const {rewards}=await import('/src/features/workspace/rewards.js');
   // Cover both independently loaded startup/workspace orders with the real controller.
   if(lateWallet)initializeRewardIdentity(app);
   rewards();
   if(!lateWallet)initializeRewardIdentity(app);
   window.restoreCreatorWallet=()=>{session={address:wallet};document.documentElement.dataset.connectedWallet=wallet;window.dispatchEvent(new Event('funded:reward-identity-change'));};
   window.disconnectCreatorWallet=()=>{session=null;document.documentElement.dataset.connectedWallet='';window.dispatchEvent(new Event('funded:reward-identity-change'));};
   if(lateWallet)window.restoreCreatorWallet();
   (await import('/src/features/experience/metric-accents.js')).mountMetricAccents();
   (await import('/src/features/experience/metric-motion.js')).mountMetricMotion();
  },lateWallet);
  await page.locator('#rewards-row-creator > summary').click();
  const signIn=page.getByRole('button',{name:/Sign in with wallet to see creator fees/});
  await expect(signIn).toBeVisible();
  await expect(page.locator('#x-identity-status')).toHaveText('Sign in to see rewards linked to your X account.');
  // Use only an inert fixture session, never a real wallet or signing action.
  await signIn.click();
  const claim=page.getByRole('button',{name:'Claim 0.002448848 SOL',exact:true});
  await expect(claim).toBeVisible();
  for(const width of [320,390,900,1280]){
   await page.setViewportSize({width,height:1000});
   await page.evaluate(()=>window.creatorApp.refreshWalletClaimPanels());
   await expect(claim).toBeVisible();
   assert.equal(await page.locator('#creator-claim-panel').count(),1);
   assert.equal(await page.locator('#rewards-row-x #creator-claim-panel').count(),0);
   assert.equal(await page.evaluate(()=>document.documentElement.scrollWidth<=innerWidth),true);
   const visual=await claim.evaluate(el=>({height:el.getBoundingClientRect().height,color:getComputedStyle(el).color,clipped:el.scrollWidth>el.clientWidth+1}));
   assert.ok(visual.height>=44);assert.equal(visual.clipped,false);assert.equal(visual.color,'rgb(243, 246, 250)');
  }
  assert.equal(await page.evaluate(()=>window.creatorRequests.includes('/api/x-fee/claims')),false);
  await page.evaluate(()=>window.disconnectCreatorWallet());
  await expect(page.locator('#creator-claim-panel')).toBeHidden();
 }finally{await browser.close();await server.close();}
});
