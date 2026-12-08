import test from 'node:test';
import assert from 'node:assert/strict';
import {readFile} from 'node:fs/promises';
import {createServer} from 'vite';
import {chromium} from '@playwright/test';
test('airdrop cards separate pending migration, unavailable status reads and actual market evidence',async()=>{
 const server=await createServer({server:{host:'127.0.0.1',port:0},logLevel:'silent'});await server.listen();const browser=await chromium.launch();
 try{
  const index=await readFile(new URL('../index.html',import.meta.url),'utf8'),styles=[...index.matchAll(/<link\b[^>]*rel="stylesheet"[^>]*>/g)].map(m=>m[0]).join('');
  const page=await browser.newPage({viewport:{width:390,height:1000}}),errors=[];page.on('pageerror',error=>errors.push(error.message));
  await page.route('**/readiness-fixture',route=>route.fulfill({contentType:'text/html',body:`<meta name="viewport" content="width=device-width,initial-scale=1">${styles}<body class="page-route page-route-airdrops product-experience-style"><main id="main-content"><section id="airdrops"><div id="airdrop-directory"></div></section></main>`}));
  await page.goto(`http://127.0.0.1:${server.httpServer.address().port}/readiness-fixture`);
  await page.evaluate(async()=>{
   const {createAirdropDirectoryController}=await import('/src/app/controllers/airdrop-directory.js');
   const {airdropClaimState}=await import('/airdrop-directory-model.js');const {tokenCardData,tokenCardEvidenceLabel,formatPolicyTokenCount}=await import('/token-card-data.js');
   const mint='33NPS7SsXjrY81c3dmKj1y8PFPtNLr3foCnZ3kJJFZzf';
   const app={verifiedLaunchPolicies:[{mint,symbol:'EXWIC',name:'Referral acceptance',onchainVerified:true,communityAirdrop:{allocationPercent:3,reservedTokens:30000000}}],
    assets:[{address:mint,complete:false,migrated:false}],verifiedCommunityReserves:new Map(),communityReserveStates:new Map(),communityReserveStatus:'unavailable',
    airdropClaimState,tokenCardData,tokenCardEvidenceLabel,formatPolicyTokenCount,verifiedLaunchPoliciesStatus:'ready',airdropDirectoryStatus:'all',airdropDirectoryPage:1,
    AIRDROP_DIRECTORY_PAGE_SIZE:10,communityWalletAllocations:new Map(),connectedWalletAddress:null,escapeHtml:value=>String(value??''),icon:()=>'',
    verifiedLaunchPolicyForMint:()=>app.verifiedLaunchPolicies[0],exploreBoostAmountMarkup:()=>'',exploreSocialLinksMarkup:()=>'',tokenCardWatchMarkup:()=>'',tokenCardShareMarkup:()=>'',loadVerifiedTokenLogos:()=>{}};
   Object.assign(app,createAirdropDirectoryController(app));window.fixture=app;app.renderAirdropDirectory();
  });
  const evidence=page.locator('.directory-evidence');
  assert.match(await evidence.textContent(),/Awaiting verified migration/);assert.match(await evidence.textContent(),/Airdrop status check unavailable/);
  assert.match(await evidence.textContent(),/Market data verified/);assert.doesNotMatch(await evidence.textContent(),/Delivery unavailable|market check unavailable/);
  assert.equal(await page.locator('[data-inline-status]').textContent(),'Awaiting verified migration');
  await page.evaluate(()=>{const a=window.fixture,mint=a.verifiedLaunchPolicies[0].mint;a.communityReserveStatus='ready';a.verifiedCommunityReserves.set(mint,{mint,verified:true,status:'funded',reservedTokens:30000000});a.renderAirdropDirectory();});
  assert.equal(await page.locator('.directory-facts > div').filter({hasText:'Snapshot'}).locator('strong').textContent(),'Pending');
  assert.equal(await page.locator('.directory-funding-line strong').textContent(),'Confirmed');assert.doesNotMatch(await evidence.textContent(),/status check unavailable/);
  await page.evaluate(()=>{window.fixture.assets=[];window.fixture.communityReserveStatus='unavailable';window.fixture.verifiedCommunityReserves.clear();window.fixture.renderAirdropDirectory();});
  assert.match(await evidence.textContent(),/Airdrop status check unavailable/);assert.match(await evidence.textContent(),/market check unavailable/);
  assert.doesNotMatch(await evidence.textContent(),/Market data verified|Awaiting verified migration/);
  await page.evaluate(()=>{const a=window.fixture,mint=a.verifiedLaunchPolicies[0].mint;a.communityReserveStatus='ready';a.verifiedCommunityReserves.set(mint,{mint,verified:true,status:'drop-active',reservedTokens:30000000,totalBaseUnits:'30000000000000',claimedBaseUnits:'1',leafCount:2,expiresAt:Math.floor(Date.now()/1000)+3600});a.renderAirdropDirectory();});
  assert.match(await evidence.textContent(),/Automatic delivery/);assert.equal(await page.locator('[data-inline-status]').textContent(),'Automatic delivery');
  for(const width of [320,390,900,1280]){await page.setViewportSize({width,height:1000});assert.equal(await page.evaluate(()=>document.documentElement.scrollWidth<=innerWidth),true);}
  assert.deepEqual(errors,[]);
 }finally{await browser.close();await server.close();}
});
