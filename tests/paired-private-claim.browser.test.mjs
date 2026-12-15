import test from 'node:test';
import assert from 'node:assert/strict';
import {readFile} from 'node:fs/promises';
import {randomUUID} from 'node:crypto';
import {chromium} from '@playwright/test';
import {createServer} from 'vite';
import bs58 from 'bs58';
import {pairedClaimFixture} from './helpers/paired-claim-fixture.mjs';
import {buildPairedClaimTransaction,pairedClaimDigest} from '../server/paired-claim-intent.mjs';
import {quotePairedClaimCosts} from '../server/paired-claim-costs.mjs';

// Real controllers, stylesheet cascade, wire verifier, signer and localStorage.
// Only bounded public replies, preview RPC and a synthetic wallet are fixtures.
async function createPage(t){
 const links=[...(await readFile('index.html','utf8')).matchAll(/<link\b[^>]*rel=["']stylesheet["'][^>]*>/g)].map(m=>m[0]);
 assert(links.length>20);
 const bootstrap='/paired-fixture-bootstrap.js';
 const server=await createServer({plugins:[{name:'paired-fixture-bootstrap',resolveId:id=>id===bootstrap?bootstrap:null,
   load:id=>id===bootstrap?"import {Buffer} from 'buffer';globalThis.Buffer??=Buffer;globalThis.global??=globalThis;":null}],cacheDir:'tmp/paired-private-ui-'+randomUUID(),server:{host:'127.0.0.1',port:0},logLevel:'silent'});
 t.after(()=>server.close());await server.listen();
 const origin='http://127.0.0.1:'+server.httpServer.address().port;
 const browser=await chromium.launch();t.after(()=>browser.close());
 const page=await browser.newPage();page.setDefaultTimeout(10000);
 page.on('close',()=>t.diagnostic('Fixture page closed'));browser.on('disconnected',()=>t.diagnostic('Fixture browser disconnected'));
 server.httpServer.on('close',()=>t.diagnostic('Fixture HTTP server closed'));
 await page.route('**/*',route=>{
  const url=new URL(route.request().url());
  if(url.origin!==origin||url.pathname.startsWith('/devnet-images'))return route.abort();
  if(url.pathname!=='/')return route.continue();
  return route.fulfill({contentType:'text/html',body:'<!doctype html><html><head><meta name="viewport" content="width=device-width,initial-scale=1">'+links.join('')+
    '</head><body class="page-route page-route-payments product-experience-style" data-bootstrap-state="ready"><main id="main-content">'+
    '<section id="payments" class="rewards-workspace"><div id="rewards-creator"></div><div id="x-claim-panel"></div><div id="sol-claim-list"></div><div id="x-sign-in" data-connected="true"></div></section>'+
    '<section id="referral-command-center" class="referral-dashboard"><div class="referral-kpi-grid"></div><div id="referral-ledger-list"></div></section></main></body></html>'});
 });
 await page.goto(origin+'/');return page;
}

async function payload(kind){
 const f=await pairedClaimFixture({kind,whole:true,token2022:kind==='referral'}),{intent:i,phase}=f,before={...f.before,version:2};
 const tx=buildPairedClaimTransaction({intent:i,phase,before}),cost=quotePairedClaimCosts({intent:i,phase,before});
 const {wallet,mint,level,quoteMint,tokenProgram,decimals,generationId,authority,programId}=i;
 const context={wallet,kind,mint,level,quoteMint,tokenProgram,decimals};
 const ids={schemaVersion:1,preparationId:'b'.repeat(64),intentId:f.pins.intentHash,messageHash:pairedClaimDigest(tx.serializeMessage()),financialAdmission:false};
 const item={...context,...ids,intendedAmountUnits:i.amountUnits,status:'awaiting-wallet-signature',networkFeeLamports:cost.networkFeeLamports,
   maximumWalletDebitLamports:cost.maximumWalletDebitLamports,blockhash:before.blockhash,lastValidBlockHeight:before.lastValidBlockHeight,
   unsignedTransactionBase64:tx.serialize({requireAllSignatures:false}).toString('base64')};
 tx.partialSign(f.keys.wallet);
 const paid={...ids,...context,originalOnly:true,amountUnits:i.amountUnits,status:'paid',signature:bs58.encode(tx.signature)};
 const row={...context,symbol:'USDC',earnedUnits:i.amountUnits,claimedUnits:'0',claimableUnits:i.amountUnits,pendingUnits:'0'};
 const header={wallet,pairedFundingMode:'paired-private-v1',pairedDeployment:{authority,programId},receiptScope:'c'.repeat(64),receiptGeneration:generationId,
   enabled:true,kinds:{creator:true,referral:true,x:false}};
 return {header,row,ids,item,paid,signed:tx.serialize({requireAllSignatures:false}).toString('base64')};
}

async function mount({header,row,ids,item,paid,signed}){
 await import('/paired-fixture-bootstrap.js');
 const {refreshCreatorClaimPanel}=await import('/src/features/fees/creator-claim-all.js');
 const {refreshReferralClaimPanel}=await import('/src/features/referrals/claim-all.js');
 const {createReferralsController}=await import('/src/app/controllers/referrals.js');
 const {createConnectionsController}=await import('/src/app/controllers/connections.js');
 const {renderXClaimAll}=await import('/src/features/rewards/x-claim-all.js');
 const {wallet,pairedDeployment,receiptScope,receiptGeneration:generationId}=header,{kind,mint,quoteMint,decimals}=row;
 const discovery={schemaVersion:1,scope:'d'.repeat(64),incomplete:true,nextCursor:'1'.repeat(64)};
 const initial={...header,discovery,claims:[],coins:{},receiptsIncomplete:true,nextReceiptCursor:'2'.repeat(64),receiptItems:[]};
 const history={...header,receiptsIncomplete:false,nextReceiptCursor:null,receiptItems:[{kind:'x',level:null,mint,quoteMint,decimals,generationId,
   intendedAmountUnits:'12345',state:'recoverable',intentId:'a'.repeat(64)}]};
 const assets={...header,coins:{[mint]:{symbol:'TEST'}},discovery:{...discovery,incomplete:false,nextCursor:null},
   claims:[row,{...row,kind:'x',level:null,earnedUnits:'12345',releasedUnits:'12345',claimableUnits:'0',pendingUnits:'12345'}]};
 const bytes=value=>Uint8Array.from(atob(value),c=>c.charCodeAt(0));
 const calls=window.calls=[],toasts=window.toasts=[];
 const session={address:wallet,provider:{async signTransaction(tx){
  calls.push('wallet');
  if(!Object.keys(localStorage).some(k=>k.startsWith('funded.paired-claim.selection')))throw Error('Selector not retained');
  return tx.constructor.from(bytes(signed));
 }}};
 const app={EXPLORE_CLUSTER:'devnet',APP_CLUSTER:'devnet',serviceFeeConfig:{tradeReferrals:{enabled:false}},document,
  captureWalletSession:()=>session,isWalletSessionCurrent:s=>s===session,assertWalletSessionCurrent:s=>{if(s!==session)throw Error('Identity changed');},
  ensureReferralSession:async()=>true,walletSignIn:{ensure:async()=>true},showToast:m=>{toasts.push(m);console.info(m);},renderShareInsights(){},syncServerReferralState(){},
  renderReferralActivityEmpty(){},renderReferralLedgerEmpty(){},refreshXClaims(){},
  base64ToBytes:bytes,bytesToBase64:b=>btoa(String.fromCharCode(...b)),
  getTradePreviewConnection:async()=>({getBalance:async()=>100000000,getFeeForMessage:async()=>({value:10000}),getAccountInfo:async()=>null,getMinimumBalanceForRentExemption:async n=>1000+n,
   getBlockHeight:async()=>400,isBlockhashValid:async()=>({value:true})}),
  apiRequest:async(path,options)=>{
   const url=new URL(path,location.origin),body=options?.body;
   if(url.pathname==='/api/paired-claims'){
    const type=url.searchParams.has('receiptAfter')?'history':url.searchParams.has('discoveryAfter')?'assets':'initial';
    calls.push(type);return {data:type==='history'?history:type==='assets'?assets:initial};
   }
   if(body){
    if(body.recoveryOnly){calls.push('check');return{data:{...body,mint,wallet,kind:'x',quoteMint,decimals,status:'verification-pending',originalOnly:true,financialAdmission:false}};}
    calls.push(body.action);
    if(body.action==='submit-wallet'&&(body.walletTransactionBase64!==signed||!Object.keys(localStorage).some(k=>k.startsWith('funded.paired-claim.approval'))))
      throw Error('Signed wire not retained');
    if(body.action==='execute'&&kind==='creator')throw Error('Lost execution response');
    return {data:{schemaVersion:1,mode:'paired-private-v1',generationId,wallet,kind,mint,receiptScope,pairedDeployment,financialAdmission:false,
      results:[body.action==='prepare'?item:body.action==='submit-wallet'?{...ids,status:'wallet-archived'}:paid]}};
   }
   return {available:true,data:{wallet,claims:[],coins:{},referrer:null}};
  }};
 const {connectionConfig,getSolana}=createConnectionsController(app);Object.assign(app,{connectionConfig,getSolana});
 if(kind==='creator')await refreshCreatorClaimPanel(app);else{
  await refreshReferralClaimPanel(app);
  await createReferralsController(app).refreshReferralClaims();
 }
 renderXClaimAll(app,[],{document,paired:initial});
 const {mountMetricAccents}=await import('/src/features/experience/metric-accents.js');
 const {mountMetricMotion}=await import('/src/features/experience/metric-motion.js');
 mountMetricAccents();mountMetricMotion();
}

async function inspect(page,buttons,minHeight){
 for(const width of [320,390,900,1280]){
  await page.setViewportSize({width,height:940});
  const stats=await buttons.evaluateAll(nodes=>nodes.map(node=>{
   const rect=node.getBoundingClientRect(),style=getComputedStyle(node);
   const panel=node.closest('.earnings-claim-panel'),metric=panel?.querySelector('.payout-summary-totals .payout-asset-amount');
   const borders=panel?['Top','Right','Bottom','Left'].map(side=>getComputedStyle(panel)['border'+side+'Style']):null;
   return {width:rect.width,height:rect.height,left:rect.left,right:rect.right,color:style.color,border:style.borderStyle,borders,
     metric:metric?getComputedStyle(metric).color:null,
     overflow:document.documentElement.scrollWidth>innerWidth+1,display:style.display};
  }));
  assert(stats.length);
  for(const s of stats){
   assert(s.height>=minHeight&&s.width>0&&s.left>=-1&&s.right<=width+1&&!s.overflow,JSON.stringify({width,s}));
   if(s.borders)assert.deepEqual(s.borders,['solid','solid','solid','solid']);
   if(s.metric)assert.notEqual(s.metric,'rgba(0, 0, 0, 0)');
   assert.notEqual(s.color,'rgba(0, 0, 0, 0)');assert.notEqual(s.border,'none');assert.notEqual(s.display,'none');
  }
 }
}

test('paired private controllers page empty rewards, separate X receipts and recover a lost creator result after reload at all widths',{timeout:120000},async t=>{
 const page=await createPage(t),creator=await payload('creator'),referral=await payload('referral');
 page.on('pageerror',error=>t.diagnostic(error.message));
 page.on('console',line=>{if(line.type()==='info')t.diagnostic(line.text().slice(0,200));});
 const route=async(selector,historyFirst)=>{
  t.diagnostic('Checking '+selector);
  const panel=page.locator(selector);
  const more=panel.getByRole('button',{name:'Load more coins'}),history=panel.getByRole('button',{name:'Load more receipts'});
  await inspect(page,panel.locator('button'),44);
  await (historyFirst?history:more).press('Enter');
  await (historyFirst?more:history).press('Enter');
  await panel.getByRole('button',{name:/^(Claim |Check receipt)/}).last().waitFor();
  await inspect(page,panel.locator('button'),32);return panel;
 };
 await page.evaluate(mount,creator);
 const x=await route('#x-claim-all-bar',true);
 assert.equal(await x.locator('button').count(),1);await x.getByText('Check receipt').press('Enter');
 assert.deepEqual(await page.evaluate(()=>calls),['initial','history','assets','check']);
 const creatorPanel=await route('#creator-claim-panel',false);
 await creatorPanel.locator('[data-claim-mint]').click();
 await page.waitForFunction(()=>calls.includes('execute')&&toasts.at(-1).includes('still being verified'));
 assert.deepEqual(await page.evaluate(()=>calls.filter(a=>!['initial','history','assets'].includes(a))),['check','prepare','wallet','submit-wallet','execute']);
 await page.reload();await page.evaluate(mount,creator);
 const restart=page.locator('#creator-claim-panel');
 const local=restart.getByRole('button',{name:'Check receipt'});
 await inspect(page,local,44);await local.press('Enter');
 await page.waitForFunction(()=>toasts.some(m=>m.includes('payment is verified')));
 await local.waitFor({state:'detached'});
 assert.deepEqual(await page.evaluate(()=>calls),['initial','recover']);
 await page.reload();await page.evaluate(mount,referral);
 await route('#referral-claim-panel',true);
 const center=await route('#referral-claim-center',false);
 await center.locator('#referral-claim-all').click();
 await page.waitForFunction(()=>toasts.some(m=>m.includes('paid from')));
 assert.deepEqual(await page.evaluate(()=>calls.filter(a=>!['initial','history','assets'].includes(a))),['prepare','wallet','submit-wallet','execute']);
});
