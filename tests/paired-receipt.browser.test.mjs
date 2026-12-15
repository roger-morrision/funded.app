import test from 'node:test';
import assert from 'node:assert/strict';
import {readFile} from 'node:fs/promises';
import {randomUUID} from 'node:crypto';
import {chromium} from '@playwright/test';
import {createServer} from 'vite';

test('paired Check receipt stays separate from Claim and is keyboard accessible across Rewards widths',async t=>{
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
 await page.goto(origin+'/');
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
