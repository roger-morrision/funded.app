import test from 'node:test';
import assert from 'node:assert/strict';
import {readFile} from 'node:fs/promises';
import {chromium,expect} from '@playwright/test';
import {build} from 'esbuild';

const shell=await readFile(new URL('../index.html',import.meta.url),'utf8');
const styles=[...shell.matchAll(/<link[^>]*rel="stylesheet"[^>]*>/g)].map(m=>m[0]).join('\n');
const bundles=new Map();
async function setup(width=1280,full=false){
 const browser=await chromium.launch(),page=await browser.newPage({viewport:{width,height:900}});
 await page.route('**/*',async route=>{
  const path=new URL(route.request().url()).pathname;
  if(['/creator-support-ui.js','/src/features/workspace/navigation.js','/src/features/experience/preference-transfer.js'].includes(path)){
   if(!bundles.has(path))bundles.set(path,build({entryPoints:[new URL('..'+path,import.meta.url).pathname.replace(/^\/([A-Za-z]:)/,'$1')],bundle:true,write:false,format:'esm',platform:'browser',loader:{'.css':'empty'},define:{'import.meta.env':'{}'},logLevel:'silent'}).then(r=>r.outputFiles[0].text));
   return route.fulfill({contentType:'text/javascript',body:await bundles.get(path)});
  }
  if(path==='/')return route.fulfill({contentType:'text/html',body:`<!doctype html><html><head><meta name="viewport" content="width=device-width,initial-scale=1">${styles}</head>${full?shell.slice(shell.indexOf('<body'),shell.lastIndexOf('</body>')+7).replace(/<script\b[^>]*>[\s\S]*?<\/script>/gi,''):`<body class="page-route product-experience-style"><main id="main-content" class="main-content"><div id="fixture"></div></main></body>`}</html>`});
  try{const source=await readFile(new URL('..'+path,import.meta.url),'utf8');return route.fulfill({contentType:path.endsWith('.css')?'text/css':'text/javascript',body:source.replaceAll('import.meta.env.','({}).').replace(/^import ['"][^'"]+\.css['"];\r?$/gm,'')});}catch{return route.fulfill({status:404,body:''});}
 });
 await page.goto('http://handles.test/');return {browser,page};
}

test('populated token fee routes use the shared gold handle without changing text or accessibility',async()=>{
 const {browser,page}=await setup();
 try{
  await page.evaluate(async()=>{
   const {homeLaunchFeeRouteMarkup}=await import('/src/features/home/launch-card-view.js');
   document.querySelector('#fixture').className='home-launch-card';document.querySelector('#fixture').innerHTML=homeLaunchFeeRouteMarkup({onchainVerified:true,feeDistribution:{creatorDirected:{shares:{creatorWalletPercent:40,holderAirdropPercent:20,solClaimPercent:20},recipients:{xAccount:'@Gold_Creator'}}}},{},{verifiedPolicyPercent:Number,formatVerifiedPercent:n=>`${n}%`});
  });
  await expect(page.locator('.home-launch-fee-route .x-handle')).toHaveText('@Gold_Creator');
  await expect(page.locator('.x-handle')).toHaveCSS('color','rgb(245, 196, 81)');
  await expect(page.locator('.home-launch-fee-route')).toHaveAttribute('aria-label','Trading fees: Creator 40% · Holders 20% · @Gold_Creator 20% · Platform & rewards 20%');
 }finally{await browser.close();}
});

test('launch preview and account preference messages keep identity styling through updates',async()=>{
 const {browser,page}=await setup(390,true);
 try{
  await page.evaluate(async()=>{
   const {updateLaunchPreview}=await import('/src/features/launch/preview-view.js');
   updateLaunchPreview({feeRouterState:{verified:false}},{getCommunityAllocationPercent:()=>3,getCommunityAirdropTokens:()=>30000000,getFeeDistributionInputs:()=>({creatorWalletPercent:40,holderAirdropPercent:20,solClaimPercent:20,xRecipient:'@Gold_Creator'}),getLaunchBurnPolicy:()=>({label:'Standard',tier:'standard'}),getCreatorBuySummary:()=>({sol:0}),creatorBuyExceedsWalletBalance:()=>false,formatVerifiedPercent:n=>`${n}%`,renderLaunchBurnSelection(){},updateLaunchNavigation(){}});
   const {initializePreferenceTransfer}=await import('/src/features/experience/preference-transfer.js');
   initializePreferenceTransfer({FOLLOWED_WALLETS_KEY:'fixture-follows',readFollowedWallets:()=>[],apiRequest:async()=>({available:true,data:{user:{id:'123',username:window.fixtureUser||'Gold_Creator'},content:{preferenceSync:true}}})});
   document.querySelector('#profile').style.display='block';
  });
  await expect(page.locator('#launch-summary-plain .x-handle')).toHaveCSS('color','rgb(245, 196, 81)');
  await page.evaluate(()=>[...document.querySelectorAll('button')].find(n=>n.textContent==='Load from X account').click());
  await expect(page.locator('#preference-transfer .x-handle')).toHaveText('@Gold_Creator');
  await expect(page.locator('#preference-transfer .x-handle')).toHaveCSS('color','rgb(245, 196, 81)');
  await page.evaluate(()=>{window.fixtureUser='Next_Account';});
  await page.evaluate(()=>[...document.querySelectorAll('button')].find(n=>n.textContent==='Load from X account').click());
  await expect(page.locator('#preference-transfer .x-handle')).toHaveText('@Next_Account');
 }finally{await browser.close();}
});

for(const width of [390,1280])test(`creator directory, profile, management and search use gold identities at ${width}px`,async()=>{
 const {browser,page}=await setup(width,true);
 const errors=[];page.on('pageerror',e=>errors.push(e.message));
 try{
  const creator={id:'123',handle:'@Gold_Creator',name:'Creator',cluster:'devnet',identityVerified:true,coinCount:0,coins:[],updates:[],receipts:[],profile:{}};
  await page.route('**/api/**',route=>{
   const path=new URL(route.request().url()).pathname;
   return route.fulfill({json:path==='/api/creators'?{cluster:'devnet',creators:[creator]}:path==='/api/creators/123'?creator:path==='/api/creator-support/me'?{user:{id:'123',username:'Gold_Creator'},csrf:'fixture',coins:[],profile:{}}:[]});
  });
  await page.evaluate(async()=>{location.hash='#creators';await import('/creator-support-ui.js');});
  await expect(page.locator('.creator-card .x-handle')).toHaveText('@Gold_Creator');
  await expect(page.locator('.creator-card .x-handle')).toHaveCSS('color','rgb(245, 196, 81)');
  await page.evaluate(()=>{location.hash='#creator/123';});
  await expect(page.locator('.creator-hero .x-handle')).toHaveText('@Gold_Creator');
  await expect(page.locator('.creator-hero .x-handle')).toHaveCSS('color','rgb(245, 196, 81)');
  await page.evaluate(()=>{location.hash='#creator-settings';});
  await expect(page.locator('.creator-settings-page h1 .x-handle')).toHaveText('@Gold_Creator');
  await expect(page.locator('.creator-settings-page h1 .x-handle')).toHaveCSS('color','rgb(245, 196, 81)');
  await page.evaluate(async()=>{const {navigation}=await import('/src/features/workspace/navigation.js');navigation();document.querySelector('#header-search-dialog').showModal();});
  await page.locator('#header-search-input').fill('Gold');
  await expect(page.locator('#header-search-results .x-handle')).toHaveText('@Gold_Creator');
  await expect(page.locator('#header-search-results .x-handle')).toHaveCSS('color','rgb(245, 196, 81)');
  assert.equal(await page.locator('#header-search-results .header-search-identity small').evaluate(n=>n.scrollWidth<=n.clientWidth),true,'The creator handle must be readable without clipping');
  assert.deepEqual(errors,[]);
  await page.screenshot({path:`tmp/x-handle-search-${width}.png`});
 }finally{await browser.close();}
});

test('trade-sharing identity is gold while the exact signing statement stays unchanged',async()=>{
 const {browser,page}=await setup();
 try{
  await page.evaluate(async()=>{
   const {mountPublicTradeShare}=await import('/public-trade-share-ui.js');
   const trade={kind:'roundtrip',network:'devnet',wallet:'wallet',mint:'mint',buyReceipt:'buy',receipt:'sell'};
   const expiresAt=new Date(Date.now()+60000).toISOString(),challengeId='a'.repeat(43);
   window.exactStatement=['funded.app public closed-trade sharing consent v1','Purpose: publish-closed-trade-on-x',`Origin: ${location.origin}`,'X account: @gold_creator','Network: Solana Devnet (test funds)','Wallet: wallet','Mint: mint','Buy receipt: buy','Sell receipt: sell',`Issued at: ${new Date().toISOString()}`,`Signature acceptance deadline: ${expiresAt}`,`Challenge: ${challengeId}`,'I authorize one factual public X summary of this exact closed trade after receipt verification. This does not authorize future trades or transactions.'].join('\n');
   window.fetch=async url=>new Response(JSON.stringify(String(url).endsWith('/config')?{enabled:true,cluster:'devnet',origin:location.origin}:{origin:location.origin,cluster:'devnet',wallet:'wallet',mint:'mint',account:'gold_creator',challengeId,expiresAt,statement:window.exactStatement}),{status:200,headers:{'content-type':'application/json'}});
   const dialog=document.createElement('dialog');dialog.innerHTML='<p id="share-status"></p>';document.body.append(dialog);dialog.showModal();
   await mountPublicTradeShare(dialog,trade,{assertCurrent(){}});
  });
  await page.locator('#public-trade-share > summary').click();
  await page.locator('#public-share-preview').click();
  for(const selector of ['#public-share-statement .x-handle','#public-share-permission .x-handle'])await expect(page.locator(selector)).toHaveCSS('color','rgb(245, 196, 81)');
  assert.equal(await page.locator('#public-share-statement').textContent(),await page.evaluate(()=>window.exactStatement));
  await expect(page.locator('#public-share-sign')).toBeDisabled();
 }finally{await browser.close();}
});

for(const width of [320,390,900,1280])test(`gold identities survive real card/receipt rerenders and overlay contexts at ${width}px`,async()=>{
 const {browser,page}=await setup(width);
 try{
  await page.evaluate(async()=>{
   const root=document.querySelector('#fixture');
   root.innerHTML='<section id="coin-page"><div id="coin-fee-route"><span id="coin-fee-route-value"></span></div></section><section id="spotlight" class="home-rewards-spotlight"><div data-home-reward-grid="sol"></div></section><section id="explore" class="explore-section"><div id="explore-payout-stats"></div></section><section class="recipients-panel"><div class="payment-list"></div></section><div id="payment-list"></div><p id="launch-status"></p>';
   const policy={mint:'11111111111111111111111111111111',cluster:'devnet',onchainVerified:true,policySignature:'verified',symbol:'GOLD',name:'Gold creator',feeDistribution:{pumpCreatorFeeRoute:{percent:100},creatorDirected:{percent:80,shares:{creatorWalletPercent:40,holderAirdropPercent:20,solClaimPercent:20},recipients:{xAccount:'@Gold_Creator'}},fixedFunded:{percent:20,operations:{effectivePercentOfCreatorFees:8},appReferral:{effectivePercentOfCreatorFees:4},communityRewards:{effectivePercentOfCreatorFees:4},fundedBuyback:{effectivePercentOfCreatorFees:4}}}};
   const {renderCoinRewardsPolicy}=await import('/src/features/coin/promotion-view.js');
   const {renderSimpleRewardCards}=await import('/src/features/rewards/sol-cards-view.js');
   const {renderExplorePayoutStats}=await import('/src/features/explore/controls-view.js');
   const {renderExtendedAnalyticsDashboard}=await import('/src/features/analytics/dashboard-view.js');
   const {renderVerifiedReceiptEvidence}=await import('/src/features/payments/receipt-view.js');
   const {createLaunchPreviewController}=await import('/src/app/controllers/launch-preview.js');
   window.renderHandles=handle=>{
    policy.feeDistribution.creatorDirected.recipients.xAccount=handle;
    renderCoinRewardsPolicy(policy,policy.mint,{EXPLORE_CLUSTER:'devnet'},{getCoinMintAddress:()=>policy.mint,verifiedLaunchPolicyForMint:()=>policy});
    renderSimpleRewardCards('sol',{homeSpotlight:document.querySelector('#spotlight'),homeVerifiedLaunches:[policy],homePaidSummary:null,homeXRouteReady:true},{loadFundedTokenLogo(){}});
    renderExplorePayoutStats({EXPLORE_CLUSTER:'devnet',analyticsSummary:{feePayoutStats:{cluster:'devnet',commitment:'finalized',x:{status:'verified',paidLamports:'1',payoutCount:1,top:{handle,paidLamports:'1',payoutCount:1}}}}},{formatPayoutSol:()=> '0.000000001 SOL'});
    renderExtendedAnalyticsDashboard({assets:[],verifiedLaunchPolicies:[],receiptEvidenceChecked:true,EXPLORE_CLUSTER:'devnet',paymentHistoryEvidence:{status:'onchain-indexed',verifiedPayouts:[{source:'automatic-x',xHandle:handle,to:'11111111111111111111111111111111',signature:'proof',amountLamports:'1',actualReceivedLamports:1,recipientRentLamports:0}]}},{verifiedLaunchBurns:()=>[],exploreExplorer:p=>`https://explorer.solana.com/${p}`});
    renderVerifiedReceiptEvidence({receiptEvidenceChecked:true,paymentHistoryEvidence:{status:'onchain-indexed',verifiedPayouts:[{source:'automatic-x',xHandle:handle,to:'11111111111111111111111111111111',signature:'proof',amountLamports:'1',actualReceivedLamports:1}]}},{exploreExplorer:p=>`https://explorer.solana.com/${p}`,renderExtendedAnalyticsDashboard(){}});
    createLaunchPreviewController({}).setLaunchLinks(`Recipient: ${handle}`,[{label:'Receipt',href:'#receipt'}],false,handle);
   };
   window.renderHandles('@Gold_Creator');
   const {setXHandleText,xHandleMarkup}=await import('/src/features/shared/x-handles.js');
   const overlay=document.createElement('dialog');overlay.open=true;overlay.id='identity-overlay';document.body.append(overlay);
   setXHandleText(overlay,'Connected as @Gold_Creator','@Gold_Creator');
   root.insertAdjacentHTML('beforeend',`<p id="unsafe">${xHandleMarkup('<img src=x onerror=alert(1)>')}</p><p id="unrelated">Email a@Gold_Creator.com, @Gold_CreatorLong and @wallet</p>`);
   setXHandleText(document.querySelector('#unrelated'),document.querySelector('#unrelated').textContent,'@Gold_Creator');
  });
  for(const parent of ['#coin-fee-route-value','.home-reward-snapshot','#explore-payout-stats','.recipients-panel','#payment-list','#launch-status','#identity-overlay']){
   await expect(page.locator(`${parent} .x-handle`)).toHaveText('@Gold_Creator');
   await expect(page.locator(`${parent} .x-handle`)).toHaveCSS('color','rgb(245, 196, 81)');
   await expect(page.locator(`${parent} .x-handle`)).toHaveCSS('font-weight','600');
  }
  await expect(page.locator('#coin-fee-route-value a')).toHaveAttribute('href','https://x.com/Gold_Creator');
  await expect(page.locator('#unrelated .x-handle')).toHaveCount(0);
  await expect(page.locator('#unsafe img')).toHaveCount(0);
  await page.evaluate(()=>window.renderHandles('@Next_Account'));
  await expect(page.locator('#launch-status')).toHaveText('Recipient: @Next_Account\nReceipt');
  for(const parent of ['#coin-fee-route-value','.home-reward-snapshot','#explore-payout-stats','.recipients-panel','#payment-list','#launch-status'])await expect(page.locator(`${parent} .x-handle`)).toHaveText('@Next_Account');
 }finally{await browser.close();}
});
