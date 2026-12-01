import test from 'node:test';
import assert from 'node:assert/strict';
import {readFile} from 'node:fs/promises';
import {chromium,expect} from '@playwright/test';

const shell=await readFile(new URL('../index.html',import.meta.url),'utf8');
const styles=[...shell.matchAll(/<link[^>]*rel="stylesheet"[^>]*>/g)].map(m=>m[0]).join('\n');
const sections={
 portfolio:shell.slice(shell.indexOf('<section class="role-workspace section-block" id="my-launches"'),shell.indexOf('<section class="community-section')),
 wallet:shell.slice(shell.indexOf('<section class="wallet-page"'),shell.indexOf('</section>',shell.indexOf('<section class="wallet-page"'))+10).replace(' hidden aria-labelledby',' aria-labelledby'),
 profile:shell.slice(shell.indexOf('<section class="profile-section'),shell.indexOf('</section>',shell.indexOf('<section class="profile-section'))+10),
};
async function setup(kind,width=1280){
 const browser=await chromium.launch();const page=await browser.newPage({viewport:{width,height:900}});
 const errors=[];page.on('pageerror',e=>errors.push(e.message));
 await page.route('**/*',async route=>{
  const path=new URL(route.request().url()).pathname;
  if(path==='/')return route.fulfill({contentType:'text/html',body:`<!doctype html><html><head><meta charset="utf-8"><meta name="viewport" content="width=device-width,initial-scale=1">${styles}</head><body class="page-route product-experience-style page-route-${kind==='portfolio'?'my-launches':kind}"><main class="main-content" id="main-content">${sections[kind]}</main></body></html>`});
  try{const source=await readFile(new URL('..'+path,import.meta.url),'utf8');return route.fulfill({contentType:path.endsWith('.css')?'text/css':'text/javascript',body:path.endsWith('.js')?source.replaceAll('import.meta.env.','({}).'):source});}
  catch{return route.fulfill({status:404,body:''});}
 });
 await page.goto('http://ui.test/');
 if(kind==='portfolio')await page.evaluate(async()=>{
  const {renderPortfolio}=await import('/src/features/portfolio/holdings-view.js');
  window.state={connectedWalletAddress:'wallet-a',portfolioHoldings:{wallet:'wallet-a',status:'ready',coverage:'Full token-program coverage',accounts:[{mint:'mint-a',quantity:123.456789,decimals:9,metadata:{name:'A very long token name for responsive checking',symbol:'LONGTOKEN'},market:{priceUsd:2}}]},portfolioTradeHistory:{},assets:[],exploreScannedCount:0,PROTOCOL_FUNDED_MINT:'funded'};
  window.render=()=>renderPortfolio(window.state,{portfolioUnitPriceUsd:()=>null,walletDetailTrades:()=>[],formatOnchainAge:()=>'',exploreExplorer:p=>p});window.render();
 });
 if(kind==='wallet')await page.evaluate(async()=>{
  const {renderWalletDetail}=await import('/src/features/portfolio/wallet-detail-view.js');
  document.querySelector('#wallet-page').style.setProperty('display','block','important');
  window.address='wallet-a';window.state={connectedWalletAddress:'wallet-a',portfolioHoldings:{wallet:'wallet-a',status:'ready',accounts:[]},portfolioTradeHistory:{wallet:'wallet-a',status:'ready',scannedSignatures:0,coverage:'complete'},verifiedLaunchPoliciesStatus:'ready',exploreScannedCount:0,assets:[],exploreProviderStatus:'',walletBalanceLamports:202878,coinSolUsdPrice:0,walletDetailTab:'activity',walletDetailFilter:'all',walletHistory:{wallet:'wallet-a',status:'ready',rows:[],coverage:{}},fundedBurnState:{},PROTOCOL_FUNDED_MINT:'funded'};
  window.render=()=>renderWalletDetail(window.state,{getWalletDetailAddress:()=>window.address,walletDetailLaunches:()=>[],walletDetailTrades:()=>[],walletDetailBurned:()=>0,walletLaunchTimestamp:()=>0,validateSolanaMint:()=>({valid:true}),getFollowedWallets:()=>[],formatSol:n=>`${n/1e9} SOL`,formatOnchainAge:()=>'',walletDetailEmpty:(title,detail)=>`<div class="empty-state">${title} ${detail}</div>`,loadWalletRowLogos(){},exploreExplorer:p=>p});
  document.querySelector('#wallet-detail-filters').addEventListener('click',e=>{const key=e.target.dataset.walletFilter;if(key){window.state.walletDetailFilter=key;window.render();}});
  window.render();
 });
 return {browser,page,errors};
}

test('Portfolio keeps calculation details and creator tools expandable without changing wallet values',async()=>{
 const {browser,page,errors}=await setup('portfolio');
 try{
  await expect(page.locator('#portfolio-total-value')).toHaveText('$246.91');
  await expect(page.locator('.portfolio-holding-head > span')).toHaveCount(3);
  await expect(page.locator('.portfolio-holding-row > span')).toHaveCount(3);
  await expect(page.locator('#portfolio-observed-pnl')).not.toBeVisible();
  await page.locator('.portfolio-calculations > summary').press('Enter');
  await expect(page.locator('#portfolio-calculation-basis')).toBeVisible();
  await expect(page.locator('#portfolio-calculation-basis')).toContainText('missing values are not zero');
  await expect(page.locator('#creator-launch-empty')).not.toBeVisible();
  await page.locator('.portfolio-creator-tools > summary').press('Enter');
  await expect(page.locator('#creator-launch-empty')).toBeVisible();
  await page.evaluate(()=>{window.state.portfolioHoldings.coverage='Partial token-program coverage';window.render();});
  await expect(page.locator('#portfolio-total-value')).toHaveText('≥$246.91');
  await page.evaluate(()=>{window.state.connectedWalletAddress='wallet-b';window.state.portfolioHoldings.status='loading';window.render();});
  await expect(page.locator('#portfolio-total-value')).toHaveText('—');
  await expect(page.locator('#portfolio-holding-rows')).not.toContainText('LONGTOKEN');
  await page.evaluate(()=>{window.state.connectedWalletAddress='';window.render();});
  await expect(page.locator('#portfolio-holdings-disconnected')).toBeVisible();
  assert.deepEqual(errors,[]);
 }finally{await browser.close();}
});

test('Wallet disclosures preserve active filters, tab scope and displayed-wallet balance',async()=>{
 const {browser,page,errors}=await setup('wallet');
 try{
  await expect(page.locator('#wallet-stat-sol')).toHaveText('0.000202878 SOL');
  await expect(page.locator('#wallet-detail-content > .source-note:empty')).toHaveCount(0);
  assert.ok(await page.locator('#wallet-detail-content').evaluate(n=>n.getBoundingClientRect().height<180));
  await expect(page.locator('#wallet-stat-trades')).not.toBeVisible();
  await page.locator('.wallet-metrics-details > summary').press('Enter');
  await expect(page.locator('#wallet-stat-trades')).toBeVisible();
  await page.locator('.wallet-filter-details > summary').press('Enter');
  await page.locator('[data-wallet-filter="buy"]').click();
  await page.locator('.wallet-filter-details > summary').click();
  await expect(page.locator('[data-wallet-filter-label]')).toHaveText('Buy');
  await page.evaluate(()=>{window.state.walletDetailTab='holdings';window.render();});
  await expect(page.locator('.wallet-filter-details')).not.toBeVisible();
  await page.evaluate(()=>{window.state.walletDetailTab='activity';window.state.walletDetailFilter='bonus';window.address='wallet-b';window.state.publicHoldings={wallet:'wallet-a',status:'ready',solLamports:'999999999'};window.render();});
  await expect(page.locator('[data-wallet-filter-label]')).toHaveText('All');
  await expect(page.locator('#wallet-stat-sol')).toHaveText('—');
  await page.locator('.wallet-filter-details > summary').click();
  await expect(page.locator('[data-wallet-filter="bonus"]')).not.toBeVisible();
  assert.deepEqual(errors,[]);
 }finally{await browser.close();}
});

test('Profile keeps connection visible and preferences collapsed across incremental layout updates',async()=>{
 const {browser,page,errors}=await setup('profile');
 try{
  await page.evaluate(async()=>{
   const {layoutProfile}=await import('/src/features/workspace/profile-layout.js');window.layout=layoutProfile;
   const preference=document.createElement('details');preference.id='trade-preferences-details';preference.innerHTML='<summary>Trade preferences</summary><button id="test-save">Save preferences</button>';
   document.querySelector('#profile').append(preference);document.querySelector('#test-save').addEventListener('click',()=>window.saved=true);layoutProfile();
  });
  await expect(page.locator('#profile-connect')).toBeVisible();
  await expect(page.locator('#test-save')).not.toBeVisible();
  await page.locator('#trade-preferences-details > summary').press('Enter');
  await page.locator('#test-save').click();assert.equal(await page.evaluate(()=>window.saved),true);
  await page.evaluate(()=>window.layout());await expect(page.locator('#test-save')).toBeVisible();
  await page.evaluate(async()=>{
   (await import('/src/features/trade/quick-buy-menu.js')).mountQuickBuySettings();
   const report=document.createElement('section');report.id='issue-reports';report.className='flow-panel';report.innerHTML='<h2>Report a problem</h2><button id="test-report">Review report</button>';
   document.querySelector('#profile').append(report);document.querySelector('#test-report').addEventListener('click',()=>window.reviewed=true);window.layout();
  });
  await expect(page.locator('#quick-buy-settings')).not.toBeVisible();
  await expect(page.locator('#test-report')).not.toBeVisible();
  await page.locator('#quick-buy-settings-details > summary').press('Enter');
  await page.locator('[data-quick-buy-reset]').click();
  await expect(page.locator('.quick-buy-status')).toHaveText('Reset to the default amounts.');
  await page.locator('#issue-reports-details > summary').press('Enter');
  await page.locator('#test-report').click();assert.equal(await page.evaluate(()=>window.reviewed),true);
  await page.locator('[data-settings-target="preferences"]').click();
  await expect(page.locator('#settings-preferences-title')).toBeFocused();
  assert.deepEqual(errors,[]);
 }finally{await browser.close();}
});

test('first report action opens the report form when its lazy panel arrives',async()=>{
 const {browser,page,errors}=await setup('profile');
 try{
  await page.evaluate(async()=>{
   (await import('/src/features/workspace/profile-layout.js')).mountProfileLayout();
   const link=document.createElement('a');link.href='#profile';link.dataset.reportContext='/token/example';link.textContent='Report this step';document.querySelector('#profile').append(link);
  });
  await page.getByRole('link',{name:'Report this step'}).click();
  await page.evaluate(()=>{
   const report=document.createElement('section');report.id='issue-reports';report.className='flow-panel';report.innerHTML='<h2>Report a problem</h2><button>Review this report</button>';document.querySelector('#profile').append(report);
  });
  await expect(page.getByRole('button',{name:'Review this report'})).toBeVisible();
  assert.deepEqual(errors,[]);
 }finally{await browser.close();}
});

for(const width of [320,390,900,1280])test(`Portfolio and Wallet fit ${width}px with readable amounts`,async()=>{
 for(const kind of ['portfolio','wallet','profile']){
  const {browser,page,errors}=await setup(kind,width);
  try{
   if(kind==='profile')await page.evaluate(async()=>{(await import('/src/features/workspace/profile-layout.js')).layoutProfile();});
   assert.equal(await page.evaluate(()=>document.documentElement.scrollWidth<=innerWidth),true,kind+' overflow');
   const amount=page.locator(kind==='portfolio'?'#portfolio-total-value':kind==='wallet'?'#wallet-stat-sol':'#profile-connect');
   assert.equal(await amount.evaluate(n=>n.scrollWidth<=n.clientWidth),true,kind+' amount clipped');
   if(width===390||width===1280)await page.screenshot({path:`tmp/${kind}-cleanup-${width}.png`,fullPage:true});
   assert.deepEqual(errors,[]);
  }finally{await browser.close();}
 }
});
