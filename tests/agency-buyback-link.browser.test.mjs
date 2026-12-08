import test from 'node:test';
import assert from 'node:assert/strict';
import {readFile} from 'node:fs/promises';
import {createServer} from 'vite';
import {chromium} from '@playwright/test';
import {MARKETING_AGENCY_POLICY as policy} from '../config/marketing-agency.js';

test('buyback receipt icons open the exact Explorer transaction and remain usable on phones',async()=>{
 const server=await createServer({server:{host:'127.0.0.1',port:0},logLevel:'silent'});await server.listen();
 const browser=await chromium.launch();
 try{
  const page=await browser.newPage(),mint='C5JFX2W3YtLDmiZeUTcYjfLqXPWmW2GZZC5fbxv7ut64',signature='2'.repeat(88);
  const index=await readFile(new URL('../index.html',import.meta.url),'utf8');
  const styles=[...index.matchAll(/<link\b[^>]*rel="stylesheet"[^>]*>/g)].map(m=>m[0]).join('');
  const data={status:'deployment-verified',active:true,executionEnabled:true,policy,publishingPaused:false,
   agents:policy.agents.map(a=>({...a,enabled:true})),
   verification:{scope:'reviewed-devnet-program-and-fresh-worker',programId:'9E7wuzUbNLpauYH5BR6qPmg6mjb5qsZJW96zjLJELfCf',approvedHash:'a'.repeat(64),build:'b'.repeat(40),configRevision:1},
   launches:[],historyStatus:'worker-recorded-finalized',history:[{mint,agent:1,signature,slot:123,status:'worker-recorded-finalized',ownCoinBurnVerified:true,finalizedAt:'2026-12-08T06:00:00Z'}]};
  await page.route('**/api/**',async route=>{
   const path=new URL(route.request().url()).pathname;
   const body=path==='/api/marketing-agency'?data:path.endsWith('/eligible')?{agents:{'buyback-100k':[{mint,symbol:'RICH',name:'RICH token',marketCapUsd:123,updatedAt:'2026-12-08T06:00:00Z'}],
    'buyback-300k':[{mint,symbol:'RICH',name:'RICH token',marketCapUsd:123,updatedAt:'2026-12-08T06:00:00Z'}]}}:{};
   await route.fulfill({json:body});
  });
  await page.route('**/agency-link-fixture',route=>route.fulfill({contentType:'text/html',body:`<meta name="viewport" content="width=device-width,initial-scale=1">${styles}<link rel="stylesheet" href="/src/features/marketing/agency.css"><body class="page-route page-route-marketing-agency product-experience-style"><main class="main-content" id="main-content"></main>`}));
  await page.goto(`http://127.0.0.1:${server.httpServer.address().port}/agency-link-fixture#marketing-agency`);
  await page.evaluate(async()=>{const {initMarketingAgency}=await import('/src/features/marketing/agency-view.js');initMarketingAgency();});
  const link=page.locator('.agent-eligible-tokens[data-agent-id="buyback-100k"] .agency-buyback-receipt');
  await link.waitFor();
  assert.equal(await link.getAttribute('href'),`https://explorer.solana.com/tx/${signature}?cluster=devnet`);
  assert.equal(await link.getAttribute('target'),'_blank');assert.equal(await link.getAttribute('rel'),'noopener noreferrer');
  assert.equal(await page.locator('.agent-eligible-tokens[data-agent-id="buyback-300k"] .agency-buyback-receipt').count(),0);
  for(const width of [320,390,900,1280]){
   await page.setViewportSize({width,height:1000});await link.scrollIntoViewIfNeeded();await link.focus();
   const result=await link.evaluate(el=>({width:el.getBoundingClientRect().width,height:el.getBoundingClientRect().height,
    focus:el===document.activeElement,color:getComputedStyle(el).color,overflow:document.documentElement.scrollWidth>innerWidth}));
   assert(result.width>=44&&result.height>=44);assert.equal(result.focus,true);assert.equal(result.overflow,false);
   assert.equal(result.color,'rgb(245, 196, 81)');
  }
  await page.route('https://explorer.solana.com/**',route=>route.fulfill({contentType:'text/html',body:'Explorer receipt fixture'}));
  const popupPromise=page.waitForEvent('popup');await link.press('Enter');const popup=await popupPromise;await popup.waitForLoadState();
  assert.equal(popup.url(),`https://explorer.solana.com/tx/${signature}?cluster=devnet`);await popup.close();
 }finally{await browser.close();await server.close();}
});
