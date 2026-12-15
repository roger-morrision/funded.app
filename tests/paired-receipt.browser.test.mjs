import test from 'node:test';
import assert from 'node:assert/strict';
import {readFile} from 'node:fs/promises';
import {randomUUID} from 'node:crypto';
import {chromium} from '@playwright/test';
import {createServer} from 'vite';

async function fixture(t){
 const links=[...(await readFile('index.html','utf8')).matchAll(/<link\b[^>]*rel=["']stylesheet["'][^>]*>/g)].map(m=>m[0]);
 assert(links.length>20);
 const server=await createServer({cacheDir:'tmp/paired-ui-'+randomUUID(),server:{host:'127.0.0.1',port:0},logLevel:'silent'});
 t.after(()=>server.close());await server.listen();
 const origin='http://127.0.0.1:'+server.httpServer.address().port;
 const browser=await chromium.launch();t.after(()=>browser.close());
 const page=await browser.newPage();
 await page.route('**/*',route=>{
  const url=new URL(route.request().url());
  if(url.origin!==origin||url.pathname.startsWith('/devnet-images'))return route.abort();
  if(url.pathname!=='/')return route.continue();
  return route.fulfill({contentType:'text/html',body:`<!doctype html><html><head><meta name="viewport" content="width=device-width,initial-scale=1">${links.join('')}</head>
  <body class="page-route page-route-payments product-experience-style" data-bootstrap-state="ready"><main id="main-content"><section id="payments" class="rewards-workspace">
  <div id="panel" class="panel action-panel earnings-claim-panel"></div><div id="x-claim-all-bar" class="x-claim-all-bar"></div><div id="sol-claim-list"></div><div id="x-sign-in" data-connected="true"></div></section></main></body></html>`});
 });
 await page.goto(origin+'/');return page;
}

test('paired Check receipt stays separate from Claim and is keyboard accessible across Rewards widths',async t=>{
 const page=await fixture(t);
 await page.evaluate(async()=>{
  const {renderEarningsPanel}=await import('/src/features/shared/earnings-panel.js');
  const {pairedCoins}=await import('/src/features/shared/paired-claims.js');
  const {renderXClaimAll}=await import('/src/features/rewards/x-claim-all.js');
  const mint='A'.repeat(44),quoteMint='B'.repeat(44),wallet='P'.repeat(44);
  window.actions=[];
  const paired={wallet,enabled:true,kinds:{x:false,creator:false},claims:['creator','x'].map(kind=>({
   mint,quoteMint,kind,symbol:'USDC',decimals:6,earnedUnits:'1000001',claimedUnits:'0',claimableUnits:'0',pendingUnits:'1000001',
   recovery:{generationId:'generation_A',intentId:'a'.repeat(64),quoteMint,decimals:6,amountUnits:'1000001'}
  }))};
  const appState={captureWalletSession:()=>({address:wallet}),assertWalletSessionCurrent:s=>{if(s.address!==wallet)throw Error('Changed wallet');},
   refreshXClaims:async()=>{},showToast:()=>{},apiRequest:async(path,options)=>{
    window.actions.push({path,body:options.body});return {data:{wallet,mint,kind:'x',quoteMint,decimals:6,status:'verification-pending',
     originalOnly:true,financialAdmission:false,...options.body}};
   }};
  renderXClaimAll(appState,[],{document,paired});
  renderEarningsPanel(document.querySelector('#panel'),{title:'Creator fees',summary:{coins:[],total:{earned:0n,paid:0n,claimable:0n,pending:0n}},
   paired:pairedCoins(paired,'creator'),protectAmounts:true,onClaimCoin:()=>window.actions.push('claim'),onCheckReceipt:()=>window.actions.push('receipt')});
 });
 for(const width of [320,390,900,1280]){
  await page.setViewportSize({width,height:900});
  const buttons=page.getByRole('button',{name:'Check receipt',exact:true});
  assert.equal(await buttons.count(),2);
  const stats=await buttons.evaluateAll(nodes=>nodes.map(node=>{
   const style=getComputedStyle(node),rect=node.getBoundingClientRect();
   return{color:style.color,border:style.borderStyle,width:rect.width,height:rect.height,right:rect.right,left:rect.left,overflow:document.documentElement.scrollWidth>innerWidth};
  }));
  for(const s of stats){assert(s.width>0&&s.height>=32&&s.right<=width+1&&s.left>=0);assert.equal(s.overflow,false);assert.notEqual(s.color,'rgba(0, 0, 0, 0)');assert.notEqual(s.border,'none');}
 }
 await page.locator('#panel button').press('Enter');await page.locator('#x-claim-all-bar button').press('Enter');
 assert.deepEqual(await page.evaluate(()=>window.actions),['receipt',{path:'/api/tokens/'+'A'.repeat(44)+'/paired-claim/x',body:{generationId:'generation_A',intentId:'a'.repeat(64),recoveryOnly:true}}]);
});

test('empty SOL refresh reaches paired X through the real controller and clears stale receipt actions',async t=>{
 const page=await fixture(t);
 const {pairedXFixture}=await import('./helpers/paired-x-fixture.mjs');
 const {verifyPairedClaimPhase,requireVerifiedPairedPhase}=await import('../server/paired-claim-native-proof.mjs');
 const {pairedReceiptState}=await import('../server/paired-claim-recovery.mjs');
 const {projectPairedReceipts}=await import('../server/paired-token-claims.mjs');
 const f=await pairedXFixture(),{wallet,mint,quoteMint,decimals,generationId}=f.intent;
 const funding=requireVerifiedPairedPhase(await verifyPairedClaimPhase(f.funding),f.funding.pins);
 const payout=requireVerifiedPairedPhase(await verifyPairedClaimPhase(f),f.pins);
 const saved={generationId,intentId:f.pins.intentHash,status:'funded',intent:f.intent,plan:f.plan,
  phases:{funding:{original:f.funding.original,proof:funding}}};
 const projection=()=>projectPairedReceipts({kind:'x',mint,quoteMint,decimals,symbol:'USDC',earnedUnits:funding.amountUnits,
   releasedUnits:funding.amountUnits,claimedUnits:funding.amountUnits,pendingUnits:'0',claimableUnits:'0'},
  [{generationId,intentId:saved.intentId,mint,kind:'x',level:null,quoteMint,decimals,intendedAmountUnits:funding.amountUnits,state:pairedReceiptState(saved)}]);
 const funded=projection();
 saved.phases.payout={original:f.original,before:f.before};const open=projection();
 saved.phases.payout.proof=payout;saved.status='paid';const paid=projection();
 const result=await page.evaluate(async({wallet,rows})=>{
  const {createRewardIdentityController}=await import('/src/app/controllers/reward-identity.js');
  const {refreshXClaims}=await import('/src/features/rewards/x-claim-controller.js');
  const bar=document.querySelector('#x-claim-all-bar');bar.textContent='stale reward';
  window.listed=0;window.mode='open';
  const app={captureWalletSession:()=>({address:wallet}),isWalletSessionCurrent:()=>true,refreshXClaimsFeature:refreshXClaims,
   renderXClaimSummary:()=>{},syncXClaimFlow:()=>{},apiRequest:async path=>{
    if(path==='/api/x-fee/claims')return{available:window.mode!=='unavailable',data:{claims:[]}};
    if(path.startsWith('/api/paired-claims?')){
     window.listed++;
     return{data:{wallet,enabled:true,claims:window.mode==='empty'?[]:[rows[window.mode]]}};
    }
    return{available:false};
   }};
  const controller=createRewardIdentityController(app);window.refresh=()=>controller.refreshXClaims();
  const claims=await window.refresh();return{claims,listed:window.listed};
 },{wallet,rows:{open,funded,paid}});
 assert.deepEqual(result,{claims:[],listed:1});
 const bar=page.locator('#x-claim-all-bar');
 await bar.getByRole('button',{name:'Check receipt'}).waitFor();
 assert.match(await bar.innerText(),/Verifying 0\.0001 USDC/);
 assert.doesNotMatch(await bar.innerText(),/stale reward/);
 await page.evaluate(async()=>{window.mode='funded';await window.refresh();});
 await page.waitForFunction(()=>window.listed===2&&!document.querySelector('#x-claim-all-bar button'));
 assert.match(await bar.innerText(),/Verifying 0\.0001 USDC/);
 assert.match(await bar.innerText(),/Claimed 0 USDC/);
 await page.evaluate(async()=>{window.mode='paid';await window.refresh();});
 await page.waitForFunction(()=>window.listed===3&&document.querySelector('#x-claim-all-bar').textContent.includes('Claimed 0.0001 USDC'));
 assert.doesNotMatch(await bar.innerText(),/Verifying|Check receipt/);
 await page.evaluate(async()=>{window.mode='empty';await window.refresh();});
 await bar.waitFor({state:'hidden'});
 await page.evaluate(async()=>{window.mode='unavailable';const bar=document.querySelector('#x-claim-all-bar');bar.hidden=false;bar.textContent='stale reward';await window.refresh();});
 assert.equal(await bar.innerText(),'');assert.equal(await bar.isHidden(),true);
});

test('Referrals controller checks only the retained receipt even with additional claimable fees',async t=>{
 const page=await fixture(t);
 await page.evaluate(async()=>{
  const {createReferralsController}=await import('/src/app/controllers/referrals.js');
  const wallet='P'.repeat(44),mint='A'.repeat(44),quoteMint='B'.repeat(44);
  document.querySelector('#payments').insertAdjacentHTML('beforeend','<section id="referral-command-center"><div class="referral-kpi-grid"></div></section>');
  window.actions=[];const empty=()=>{};
  const app={connectedWalletAddress:wallet,captureWalletSession:()=>({address:wallet}),isWalletSessionCurrent:()=>true,assertWalletSessionCurrent:empty,
   ensureReferralSession:async()=>true,syncServerReferralState:empty,renderShareInsights:empty,renderReferralActivityEmpty:empty,renderReferralLedgerEmpty:empty,showToast:empty,
   apiRequest:async(path,options)=>{
    if(options?.method==='POST'){window.actions.push([path,options.body]);return{data:{wallet,mint,kind:'referral',quoteMint,decimals:6,
     ...options.body,status:'verification-pending',financialAdmission:false,originalOnly:true}};}
    if(path.startsWith('/api/paired-claims?'))return{data:{wallet,enabled:true,claims:[{kind:'referral',level:1,mint,quoteMint,decimals:6,symbol:'USDC',
     earnedUnits:'1000002',pendingUnits:'1000001',claimedUnits:'0',claimableUnits:'1',recovery:{generationId:'generation_A',intentId:'a'.repeat(64),quoteMint,decimals:6,amountUnits:'1000001'}}]}};
    return{available:true,data:{wallet,claims:[],referrer:null}};
   }};
  window.referrals=createReferralsController(app);await window.referrals.refreshReferralClaims();
 });
 const button=page.locator('#referral-claim-center').getByRole('button',{name:'Check receipt',exact:true});
 assert.equal(await button.count(),1);
 await button.press('Enter');
 assert.deepEqual(await page.evaluate(()=>window.actions),[['/api/tokens/'+'A'.repeat(44)+'/paired-claim/referral',{generationId:'generation_A',intentId:'a'.repeat(64),recoveryOnly:true}]]);
});

test('a manual continuation reveals later receipts while preserving the first page and refusing a changed identity',async t=>{
 const page=await fixture(t);
 await page.evaluate(async()=>{
  const {renderXClaimAll}=await import('/src/features/rewards/x-claim-all.js');
  const wallet='P'.repeat(44),quoteMint='B'.repeat(44),session={address:wallet};
  const data=index=>({enabled:true,wallet,receiptScope:'e'.repeat(64),receiptsIncomplete:index<2,
    nextReceiptCursor:index<2?String(index+1).repeat(64):null,claims:['A','D','E'].map((key,n)=>({
      kind:'x',mint:key.repeat(44),quoteMint,decimals:6,symbol:'USDC',earnedUnits:'1000001',claimedUnits:'0',pendingUnits:'1000001',claimableUnits:'0',
      ...(n===index?{recovery:{intentId:String(n+1).repeat(64),generationId:'generation_A',quoteMint,decimals:6,amountUnits:'1000001'}}:{})
    }))});
  window.requests=[];window.alerts=[];
  const appState={captureWalletSession:()=>session,isWalletSessionCurrent:s=>s===session,assertWalletSessionCurrent:()=>{},showToast:message=>window.alerts.push(message),
   apiRequest:async path=>{window.requests.push(path);return{data:window.requests.length===1?data(1):{...data(2),receiptScope:'d'.repeat(64)}};}};
  renderXClaimAll(appState,[],{document,paired:data(0)});
 });
 const bar=page.locator('#x-claim-all-bar'),more=bar.getByRole('button',{name:'Load more receipts'}),check=bar.getByRole('button',{name:'Check receipt'});
 assert.equal(await check.count(),1);assert.equal(await more.count(),1);
 await more.press('Enter');assert.equal(await check.count(),2);
 await more.press('Enter');assert.equal(await check.count(),2);
 const {requests,alerts}=await page.evaluate(()=>({requests:window.requests,alerts:window.alerts}));
 assert.equal(requests.length,2);assert(requests[0].endsWith('&receiptAfter='+'1'.repeat(64)));assert(requests[1].endsWith('&receiptAfter='+'2'.repeat(64)));
 assert.equal(alerts.length,1);
});

for (const [name, panelId, kind] of [
 ['Referrals', 'referral-claim-center', 'referral'],
 ['Rewards referral panel', 'referral-claim-panel', 'referral'],
 ['Rewards creator panel', 'creator-claim-panel', 'creator'],
]) {
 test(name + ' renders the merged receipt page without restarting the wallet refresh', async t => {
  const page = await fixture(t);
  await page.evaluate(async ({panelId, kind}) => {
   const referralsPage = panelId === 'referral-claim-center';
   const wallet = 'P'.repeat(44), quoteMint = 'B'.repeat(44);
   const mints = ['A', 'D', 'E'].map(key => key.repeat(44));
   const intentId = index => String(index + 1).repeat(64);
   const listing = (index, receiptScope = 'e'.repeat(64)) => ({
    enabled: true, wallet, receiptScope, receiptsIncomplete: index < 2,
    nextReceiptCursor: index < 2 ? intentId(index) : null,
    claims: mints.map((mint, row) => ({
     kind, level: kind === 'referral' ? 1 : null, mint, quoteMint, decimals: 6, symbol: 'USDC',
     earnedUnits: '1000002', pendingUnits: '1000001', claimedUnits: '0', claimableUnits: '1',
     ...(row === index ? {recovery: {generationId: 'generation_A', intentId: intentId(row), quoteMint, decimals: 6, amountUnits: '1000001'}} : {}),
    })),
   });
   const host = document.querySelector('#payments');
   if (referralsPage) {
    document.body.classList.replace('page-route-payments', 'page-route-referrals');
    host.replaceWith(Object.assign(document.createElement('section'), {id: 'referral-command-center', className: 'referral-command-center section-block'}));
    document.querySelector('#referral-command-center').innerHTML = '<div class="referral-kpi-grid"></div>';
   } else {
    host.insertAdjacentHTML('beforeend', '<div id="x-claim-panel"></div><div id="rewards-creator"></div>');
   }
   const state = window.receiptTest = {gets: [], posts: [], alerts: [], authChecks: 0};
   const firstPage = '/api/paired-claims?wallet=' + wallet;
   let session = {address: wallet};
   let now = Date.now();
   Date.now = () => now;
   const empty = () => {};
   const app = {
    APP_CLUSTER: 'devnet', serviceFeeConfig: {tradeReferrals: {claimsEnabled: true}},
    connectedWalletAddress: wallet, captureWalletSession: () => session, isWalletSessionCurrent: candidate => candidate === session,
    assertWalletSessionCurrent: candidate => { if (candidate !== session) throw Error('Wallet changed'); },
    ensureReferralSession: async () => { state.authChecks++; return true; },
    syncServerReferralState: empty, renderShareInsights: empty, renderReferralActivityEmpty: empty, renderReferralLedgerEmpty: empty,
    showToast: message => state.alerts.push(message),
    apiRequest: async (path, options) => {
     if (options?.method === 'POST') {
      state.posts.push([path, options.body]);
      return {data: {wallet, mint: mints[1], kind, quoteMint, decimals: 6,
       ...options.body, status: 'verification-pending', financialAdmission: false, originalOnly: true}};
     }
     // Ancillary reads in a second full refresh can exhaust the shared cache TTL.
     if (path.startsWith('/api/' + kind + '-claims?') && state.gets.includes(path)) now += 5001;
     state.gets.push(path);
     if (path === firstPage) return {data: listing(0)};
     if (path === firstPage + '&receiptAfter=' + intentId(0)) {
      if (state.holdContinuation) return new Promise(resolve => {
       state.releaseContinuation = () => resolve({data: listing(1)});
      });
      return {data: listing(1)};
     }
     if (path === firstPage + '&receiptAfter=' + intentId(1)) return {data: listing(2, 'd'.repeat(64))};
     return {available: true, data: {wallet, claims: [], referrer: null}};
    },
   };
   let refresh, reset;
   if (referralsPage) {
    const {createReferralsController} = await import('/src/app/controllers/referrals.js');
    const controller = createReferralsController(app);
    refresh = controller.refreshReferralClaims;
    reset = controller.renderReferralClaimPrompt;
   } else if (kind === 'creator') {
    const {refreshCreatorClaimPanel} = await import('/src/features/fees/creator-claim-all.js');
    refresh = reset = () => refreshCreatorClaimPanel(app);
   } else {
    const {refreshReferralClaimPanel} = await import('/src/features/referrals/claim-all.js');
    refresh = reset = () => refreshReferralClaimPanel(app);
   }
   state.changeWallet = () => {
    session = null;
    app.connectedWalletAddress = '';
    return reset();
   };
   await refresh();
  }, {panelId, kind});

  const panel = page.locator('#' + panelId);
  const more = panel.getByRole('button', {name: 'Load more receipts', exact: true});
  const checks = panel.getByRole('button', {name: 'Check receipt', exact: true});
  const firstPage = '/api/paired-claims?wallet=' + 'P'.repeat(44);
  const snapshot = () => page.evaluate(() => ({gets: window.receiptTest.gets, authChecks: window.receiptTest.authChecks}));
  const initial = await snapshot();
  assert.equal(await checks.count(), 1);

  await more.press('Enter');
  await page.waitForFunction(({firstPage, panelId}) => {
   const {gets} = window.receiptTest;
   const buttons = [...document.getElementById(panelId).querySelectorAll('button')];
   return buttons.filter(button => button.textContent === 'Check receipt').length === 2
    || gets.filter(path => path === firstPage).length === 2;
  }, {firstPage, panelId});
  assert.deepEqual(await snapshot(), {...initial, gets: [...initial.gets, firstPage + '&receiptAfter=' + '1'.repeat(64)]});
  assert.equal(await checks.count(), 2);
  for (const width of [320, 390, 900, 1280]) {
   await page.setViewportSize({width, height: 900});
   const stats = await checks.evaluateAll(nodes => nodes.map(node => {
    const {left, right, height} = node.getBoundingClientRect();
    const {color, borderStyle} = getComputedStyle(node);
    return {left, right, height, color, borderStyle, overflow: document.documentElement.scrollWidth > innerWidth};
   }));
   for (const {left, right, height, color, borderStyle, overflow} of stats) {
    assert(left >= 0 && right <= width + 1 && height >= 32);
    assert.equal(overflow, false);
    assert.notEqual(color, 'rgba(0, 0, 0, 0)');
    assert.notEqual(borderStyle, 'none');
   }
  }

  await more.press('Enter');
  await page.waitForFunction(() => window.receiptTest.alerts.length === 1);
  assert.equal(await checks.count(), 2);
  assert.equal((await snapshot()).gets.at(-1), firstPage + '&receiptAfter=' + '2'.repeat(64));
  assert.deepEqual(await page.evaluate(() => window.receiptTest.posts), []);

  await checks.nth(1).press('Enter');
  await page.waitForFunction(firstPage => window.receiptTest.gets.filter(path => path === firstPage).length === 2, firstPage);
  assert.deepEqual(await page.evaluate(() => window.receiptTest.posts), [
   ['/api/tokens/' + 'D'.repeat(44) + '/paired-claim/' + kind, {generationId: 'generation_A', intentId: '2'.repeat(64), recoveryOnly: true}],
  ]);
  await page.waitForFunction(panelId => [...document.getElementById(panelId).querySelectorAll('button')]
   .filter(button => button.textContent === 'Check receipt').length === 1, panelId);

  await page.evaluate(() => { window.receiptTest.holdContinuation = true; });
  await more.press('Enter');
  await page.waitForFunction(() => Boolean(window.receiptTest.releaseContinuation));
  await page.evaluate(async () => {
   const {changeWallet, releaseContinuation} = window.receiptTest;
   await changeWallet();
   releaseContinuation();
   await Promise.resolve();
  });
  assert.equal(await checks.count(), 0);
  assert.equal(await more.count(), 0);
  assert.equal((await page.evaluate(() => window.receiptTest.posts)).length, 1);
 });
}
