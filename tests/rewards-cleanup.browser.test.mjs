import test from 'node:test';
import assert from 'node:assert/strict';
import {readFile} from 'node:fs/promises';
import {chromium,expect} from '@playwright/test';

const wallet='2actLkm7XNzh9d5cEt4VqkbA8Hgmdj6sfsMM8KexKZrP';
const shell=await readFile(new URL('../index.html',import.meta.url),'utf8');
const payments=shell.slice(shell.indexOf('<section class="section-block x-claim-page"'),shell.indexOf('<section class="capital-flow-section'));
const styles=[...shell.matchAll(/<link[^>]*rel="stylesheet"[^>]*>/g)].map(match=>match[0]).join('\n')+'<link rel="stylesheet" href="/src/features/experience/metric-motion.css">';
async function setup(width=1280){
 const browser=await chromium.launch();
 const page=await browser.newPage({viewport:{width,height:900}});
 const errors=[];page.on('pageerror',error=>errors.push(error.message));
 await page.route('**/*',async route=>{
  const path=new URL(route.request().url()).pathname;
  if(path==='/')return route.fulfill({contentType:'text/html',body:`<!doctype html><html data-connected-wallet="${wallet}"><head><meta charset="utf-8"><meta name="viewport" content="width=device-width,initial-scale=1">${styles}</head><body class="page-route product-experience-style page-route-payments"><main class="main-content" id="main-content">${payments}</main></body></html>`});
  if(path==='/api/rewards/totals')return route.fulfill({json:{rewardsLamports:'0',bonusLamports:'0',airdrops:[]}});
  if(path.startsWith('/api/'))return route.fulfill({json:{status:'active',payoutEnabled:true}});
  try{
   const source=await readFile(new URL('..'+path,import.meta.url),'utf8');
   return route.fulfill({contentType:path.endsWith('.css')?'text/css':'text/javascript',body:path.endsWith('.js')?source.replaceAll('import.meta.env.', '({}).').replace(/^import ['"][^'"]+\.css['"];\r?$/gm,''):source});
  }catch{return route.fulfill({status:404,body:''});}
 });
 await page.goto('http://rewards.test/#rewards');
 await page.evaluate(async wallet=>{
  const {rewards}=await import('/src/features/workspace/rewards.js');rewards();
  const {mountEarningsHub}=await import('/src/features/growth/earnings-hub.js');
  window.rewardApp={connectedWalletAddress:wallet};mountEarningsHub(window.rewardApp);
  const view=await import('/src/features/rewards/x-claim-view.js');
  const {loadXIdentity,refreshXClaims}=await import('/src/features/rewards/x-claim-controller.js');
  window.xAuthenticated=true;window.xAvailable=true;
  window.xClaims=[{id:'test-claim',mint:'C5JFX2W3YtLDmiZeUTcYjfLqXPWmW2GZZC5fbxv7ut64',scope:'per-mint-v3',receiptVerified:true,amountSol:0.000202878,amountLamports:'202878',payoutWallet:'another-wallet',paidAt:'2026-12-01T06:38:00Z'}];
  window.loadIdentity=()=>loadXIdentity({
   renderXClaimSummary:claims=>view.renderXClaimSummary(claims,{}),syncXClaimFlow(){},
   refreshXClaims:async()=>refreshXClaims({renderXClaimSummary:claims=>view.renderXClaimSummary(claims,{}),syncXClaimFlow(){},verifiedLaunchPolicyForMint:()=>({name:'Example coin',symbol:'EXAMPLE'}),updateClaimBindingReview(){},resetSolClaimStatus(){},apiRequest:async()=>({available:window.xClaims!==null,data:{claims:window.xClaims}})}),
   resetSolClaimStatus:()=>view.resetSolClaimStatus({captureWalletSession:()=>({address:window.rewardApp.connectedWalletAddress}),syncXClaimFlow(){}}),
   watchlistSync:{setIdentity:async()=>{}},restoreWalletFavorites:async()=>true,
   apiRequest:async()=>({available:window.xAvailable,data:{authenticated:window.xAuthenticated,configured:true,user:{id:'123',username:'reviewer'}}}),
  });
  await window.loadIdentity();
  (await import('/src/features/experience/metric-accents.js')).mountMetricAccents();
  (await import('/src/features/experience/metric-motion.js')).mountMetricMotion();
 },wallet);
 await expect(page.locator('[data-earnings-total]')).toHaveText('0 SOL');
 return {browser,page,errors};
}

test('mobile X cards show full identities and claimed values with claim-all explanation below its button',async()=>{
 const {browser,page,errors}=await setup(390);
 try{
  await page.evaluate(async()=>{
   const mint=window.xClaims[0].mint;
   window.xClaims=[{id:'ready',mint,scope:'per-mint-v3',canPrepare:true,amountLamports:'67212'},
    {...window.xClaims[0],id:'paid',amountLamports:'898429',amountSol:0.000898429}];
   await window.loadIdentity();
   const {renderXClaimAll}=await import('/src/features/rewards/x-claim-all.js');
   renderXClaimAll({captureWalletSession:()=>({address:document.documentElement.dataset.connectedWallet})},window.xClaims);
   document.querySelector('.x-claim-token-symbol').textContent='Example token with a fully visible long identity';
  });
  await page.locator('#rewards-row-x > summary').click();
  for(const width of [320,390,546,900,1280])for(const enlarged of [false,true]){
   await page.setViewportSize({width,height:1000});
   await page.evaluate(enlarged=>document.documentElement.style.fontSize=enlarged?'20px':'16px',enlarged);
   const card=page.locator('#sol-claim-list .x-claim-reward').first();
   await expect(card).toContainText('Claimed: 0.000898429 SOL');
   for(const selector of ['.x-claim-token-symbol','.x-claim-claimed','strong']){
    const geometry=await card.locator(selector).evaluate(node=>{const box=node.getBoundingClientRect(),card=node.closest('.x-claim-reward').getBoundingClientRect();return {fits:node.scrollWidth<=node.clientWidth+1,left:box.left>=card.left,right:box.right<=card.right+1,ellipsis:getComputedStyle(node).textOverflow};});
    assert(geometry.fits&&geometry.left&&geometry.right,`${selector} is fully visible at ${width}px enlarged=${enlarged}`);
    assert.notEqual(geometry.ellipsis,'ellipsis');
   }
   const layout=await page.locator('#x-claim-all-bar').evaluate(node=>{const button=node.querySelector('button').getBoundingClientRect(),note=node.querySelector('small').getBoundingClientRect();return {buttonBottom:button.bottom,noteTop:note.top};});
   assert(layout.noteTop>=layout.buttonBottom,'Claim-all explanation starts below the button');
   assert.equal(await page.evaluate(()=>document.documentElement.scrollWidth<=innerWidth),true);
  }
  await page.setViewportSize({width:390,height:1100});await page.evaluate(()=>document.documentElement.style.fontSize='16px');
  await page.screenshot({path:'tmp/rewards-mobile-full-details.png',fullPage:true});
  assert.deepEqual(errors,[]);
 }finally{await browser.close();}
});

test('runtime metric formatting preserves gold Rewards values and account actions after refresh',async()=>{
 const {browser,page,errors}=await setup();
 try{
  await page.locator('#rewards-row-x > summary').click();
  await expect(page.locator('#main-content')).toHaveAttribute('data-metric-accents-ready','true');
  await expect(page.locator('body')).toHaveAttribute('data-metric-motion-ready','true');
  const gold=await page.locator('.rewards-page-header h1').evaluate(n=>getComputedStyle(n).color);
  const visibleColor=selector=>page.locator(selector).evaluate(n=>getComputedStyle(n,n.hasAttribute('data-metric-frame')?'::after':null).color);
  for(const selector of ['#x-claim-unclaimed-value','#x-claim-pending-value','#x-claim-claimed-value'])await expect.poll(()=>visibleColor(selector)).toBe(gold);
  for(const selector of ['#x-identity-status .x-account-handle','.x-account-menu > summary','.x-claim-available .async-region-status button'])await expect.poll(()=>visibleColor(selector)).toBe(gold);
  await expect(page.locator('#x-identity-status')).toHaveText('Connected as @reviewer');
  await expect(page.locator('#x-identity-status a.x-handle')).toHaveAttribute('href','https://x.com/reviewer');
  await page.locator('.x-account-menu > summary').click();
  await expect.poll(()=>visibleColor('[data-x-account-actions] #x-sign-in')).toBe(gold);
  await page.locator('.x-claim-available .async-region-status button').click();
  await expect(page.locator('#x-claim-claimed-value')).toHaveText('0.000202878 SOL');
  await page.emulateMedia({reducedMotion:'no-preference'});
  await page.locator('#x-claim-claimed-value').scrollIntoViewIfNeeded();
  await page.evaluate(async()=>{window.xClaims[0].amountSol=0.000404041;window.xClaims[0].amountLamports='404041';await window.loadIdentity();});
  await expect(page.locator('#x-claim-claimed-value')).toHaveText('0.000404041 SOL');
  await expect(page.locator('#x-claim-claimed-value')).toHaveAttribute('data-metric-frame',/.+/);
  await expect.poll(()=>visibleColor('#x-claim-claimed-value')).toBe(gold);
  await expect(page.locator('#x-claim-claimed-value')).not.toHaveAttribute('data-metric-frame',/.+/);
  await expect.poll(()=>visibleColor('#x-claim-claimed-value')).toBe(gold);
  await page.emulateMedia({reducedMotion:'reduce'});
  await page.evaluate(async()=>{window.xClaims[0].amountSol=0.000606061;window.xClaims[0].amountLamports='606061';await window.loadIdentity();});
  await expect(page.locator('#x-claim-claimed-value')).toHaveText('0.000606061 SOL');
  await expect(page.locator('#x-claim-claimed-value')).not.toHaveAttribute('data-metric-frame',/.+/);
  await expect.poll(()=>visibleColor('#x-claim-claimed-value')).toBe(gold);
  await page.evaluate(()=>{const ordinary=document.createElement('div');ordinary.className='workspace-metrics';ordinary.innerHTML='<b id="ordinary-metric">10</b>';document.querySelector('#main-content').append(ordinary);});
  await expect.poll(()=>visibleColor('#ordinary-metric')).toBe('rgb(243, 246, 250)');
  await page.evaluate(()=>document.querySelector('#x-claim-claimed-value').classList.add('is-negative'));
  await expect.poll(()=>page.locator('#x-claim-claimed-value').evaluate(n=>n.dataset.metricAccent)).toBe('danger');
  await page.evaluate(async()=>{document.querySelector('#x-claim-claimed-value').classList.remove('is-negative');window.xClaims=null;await window.loadIdentity();});
  await expect(page.locator('#x-claim-claimed-value')).toHaveText('—');
  await expect.poll(()=>page.locator('#x-claim-claimed-value').evaluate(n=>n.dataset.metricAccent)).toBe('muted');
  await page.evaluate(async()=>{window.xAuthenticated=false;await window.loadIdentity();});
  await expect(page.locator('#x-identity-status .x-account-handle')).toHaveCount(0);
  assert.deepEqual(errors,[]);
 }finally{await browser.close();}
});

test('wallet receipts and X paid totals stay separately scoped through identity changes',async()=>{
 const {browser,page,errors}=await setup();
 try{
  await expect(page.locator('.earnings-total .eyebrow')).toHaveText('Wallet received');
  await expect(page.locator('[data-earnings-x-paid]')).toHaveText('0.000202878 SOL');
  await expect(page.locator('[data-earnings-note]')).toContainText('this wallet');
  await expect(page.locator('[data-rewards-x-status]')).toHaveText('@reviewer');
  await expect(page.locator('.reward-qualification > summary')).toBeVisible();
  await page.locator('#rewards-row-x > summary').press('Enter');
  await expect(page.locator('.x-claim-heading')).not.toContainText('Sign in');
  await expect(page.locator('#x-sign-in')).not.toBeVisible();
  await page.locator('.x-account-menu > summary').click();
  await expect(page.getByRole('button',{name:'Sign out of X'})).toBeVisible();
  await page.evaluate(async()=>{window.xClaims=null;await window.loadIdentity();});
  await expect(page.locator('[data-earnings-x-paid]')).toHaveText('Unavailable');
  await page.evaluate(async()=>{window.xAuthenticated=false;await window.loadIdentity();});
  await expect(page.locator('[data-rewards-x-status]')).toHaveText('X not connected');
  await expect(page.locator('[data-earnings-x-paid]')).toHaveText('Sign in with X');
  await expect(page.getByRole('button',{name:'Sign in with X',exact:true})).toBeVisible();
  await page.evaluate(async()=>{window.xAvailable=false;await window.loadIdentity();});
  await expect(page.getByRole('button',{name:'Sign in with X',exact:true})).toBeDisabled();
  await expect(page.locator('[data-rewards-x-status]')).toHaveText('X not connected');
  await page.evaluate(()=>{window.rewardApp.connectedWalletAddress='';window.dispatchEvent(new Event('funded:reward-identity-change'));});
  await expect(page.locator('[data-earnings-total]')).toHaveText('—');
  assert.deepEqual(errors,[]);
 }finally{await browser.close();}
});

for(const width of [320,390,900,1280])test(`exact SOL amounts fit without wrapping at ${width}px`,async()=>{
 const {browser,page,errors}=await setup(width);
 try{
  await page.locator('#rewards-row-x > summary').click();
  const values=page.locator('.x-claim-dashboard article > strong');
  await expect(values).toHaveCount(3);
  for(const value of await values.all()){
   assert.equal(await value.evaluate(node=>getComputedStyle(node).whiteSpace),'nowrap');
   assert.equal(await value.evaluate(node=>node.scrollWidth<=node.clientWidth),true);
  }
  assert.equal(await page.evaluate(()=>document.documentElement.scrollWidth<=innerWidth),true);
  if([390,1280].includes(width)){
   await page.screenshot({path:`tmp/rewards-cleanup-${width}.png`,fullPage:true});
   assert.equal(await page.locator('#x-claim-panel').evaluate(node=>getComputedStyle(node).padding),'0px');
  }
  assert.deepEqual(errors,[]);
 }finally{await browser.close();}
});

test('history leads with records and preserves advanced filter behavior',async()=>{
 const {browser,page,errors}=await setup();
 try{
  await page.evaluate(async()=>{
   const {initializeFinancialCenter}=await import('/src/features/experience/financial-center.js');
   window.rewardApp.apiRequest=async path=>({available:true,data:path.includes('/experience')
    ?{cluster:'devnet',evidence:{status:'no-records'},wallet:{address:window.rewardApp.connectedWalletAddress,rows:[]}}
    :path.includes('/buyback/')?{cluster:'devnet',pending:[],receipts:[]}:{cluster:'devnet'}});
   initializeFinancialCenter(window.rewardApp);
  });
  await page.getByRole('tab',{name:'History',exact:true}).click();
  await expect(page.locator('[data-flow-empty-title]')).toHaveText('No recorded activity yet.');
  await expect(page.locator('[data-flow-from]')).toHaveCount(0);
  await expect(page.locator('[data-history-from]')).not.toBeVisible();
  await expect(page.locator('.reward-dashboard')).not.toBeVisible();
  await page.locator('.history-advanced > summary').click();
  await page.locator('[data-history-from]').fill('2026-12-02');
  await page.locator('[data-history-to]').fill('2026-12-01');
  await expect(page.locator('#reward-history-range-error')).toContainText('End date');
  await page.locator('[data-history-reset]').click();
  await expect(page.locator('[data-history-from]')).toHaveValue('');
  await expect(page.locator('[data-history-to]')).toHaveValue('');
  await page.locator('.history-status-details > summary').click();
  await expect(page.locator('.reward-dashboard')).toBeVisible();
  await page.screenshot({path:'tmp/rewards-cleanup-history.png',fullPage:true});
  assert.deepEqual(errors,[]);
 }finally{await browser.close();}
});

test('public payment filters retain values across desktop disclosure and mobile drawer',async()=>{
 const {browser,page,errors}=await setup();
 try{
  await page.evaluate(async()=>{
   const {initializePaymentHistoryControls}=await import('/src/features/payments/history-controls.js');
   window.publicRenders=0;initializePaymentHistoryControls({document,renderHistory:()=>{window.publicRenders++;}});
  });
  await page.getByRole('tab',{name:'History',exact:true}).click();
  await page.getByRole('button',{name:'All',exact:true}).click();
  await expect(page.locator('#payment-history-from')).not.toBeVisible();
  await page.locator('.public-history-advanced > summary').click();
  await page.locator('#payment-history-from').fill('2026-12-01');
  await page.locator('#payment-history-type').selectOption('x');
  await page.setViewportSize({width:390,height:850});
  await page.getByRole('button',{name:'Filters (2)',exact:true}).click();
  await expect(page.locator('#payment-history-from')).toHaveValue('2026-12-01');
  await expect(page.locator('#payment-history-type')).toHaveValue('x');
  await page.getByRole('button',{name:'Show results',exact:true}).click();
  await page.setViewportSize({width:1280,height:900});
  await page.locator('#payment-history-clear').click();
  await expect(page.locator('#payment-history-from')).toHaveValue('');
  await expect(page.locator('#payment-history-type')).toHaveValue('all');
  assert.ok(await page.evaluate(()=>window.publicRenders)>0);
  assert.deepEqual(errors,[]);
 }finally{await browser.close();}
});

test('wallet summary keeps lamport precision and identifies incomplete totals',async()=>{
 const {browser,page}=await setup();
 try{
  await page.route('**/api/rewards/totals?**',route=>route.fulfill({json:{rewardsLamports:'1',bonusLamports:null}}));
  await page.evaluate(()=>{window.rewardApp.connectedWalletAddress='another-wallet';window.dispatchEvent(new Event('funded:reward-identity-change'));});
  await expect(page.locator('[data-earnings-total]')).toHaveText('≥ 0.000000001 SOL');
  await expect(page.locator('[data-earnings-breakdown]')).toContainText('0.000000001 SOL');
  await expect(page.locator('[data-earnings-note]')).toContainText('Partial total');
  await page.route('**/api/rewards/totals?**',route=>route.fulfill({status:503,json:{}}));
  await page.evaluate(()=>{window.rewardApp.connectedWalletAddress='third-wallet';window.dispatchEvent(new Event('funded:reward-identity-change'));});
  await expect(page.locator('[data-earnings-total]')).toHaveText('Unavailable');
  await expect(page.locator('[data-earnings-x-paid]')).toHaveText('0.000202878 SOL');
 }finally{await browser.close();}
});
