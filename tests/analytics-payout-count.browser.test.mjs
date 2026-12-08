import test from 'node:test';import assert from 'node:assert/strict';
import {chromium} from '@playwright/test';import {build} from 'esbuild';import {fileURLToPath} from 'node:url';
const bundle=await build({entryPoints:[fileURLToPath(new URL('../src/features/payments/receipt-view.js',import.meta.url))],bundle:true,write:false,format:'esm',platform:'browser',define:{'import.meta.env':'{}'},loader:{'.css':'empty'},logLevel:'silent'});
for(const width of [390,1280])test(`Analytics payout count uses recipient receipt coverage rather than scan attempts at ${width}px`,async()=>{
 const browser=await chromium.launch(),page=await browser.newPage({viewport:{width,height:900}});
 try{
  await page.route('**/*',route=>new URL(route.request().url()).pathname==='/renderer.js'?route.fulfill({contentType:'text/javascript',body:bundle.outputFiles[0].text}):route.fulfill({contentType:'text/html',body:'<main><div class="analytics-kpis"><article data-analytics-metric="payouts"><span></span><strong></strong><small></small></article></div></main>'}));
  await page.goto('http://fixture.test/');
  const result=await page.evaluate(async()=>{
   const {renderVerifiedReceiptEvidence}=await import('/renderer.js'),small=document.querySelector('small'),labels=[];
   const history={status:'onchain-indexed',verifiedPayouts:Array.from({length:248},()=>({})),checkedAutomatic:30,checkedCreator:20,checkedDaily:199,checkedOperations:2,checkedReferral:18,payoutCoverage:{scope:'v3-sol-recipient-receipts',status:'verified',recorded:248,verified:248}};
   const render=()=>{renderVerifiedReceiptEvidence({receiptEvidenceChecked:true,paymentHistoryEvidence:history},{document});labels.push(small.textContent);};
   render();history.verifiedPayouts=[{},{}];history.payoutCoverage={...history.payoutCoverage,status:'partial',recorded:3,verified:2};render();
   history.payoutCoverage={...history.payoutCoverage,status:'unavailable',recorded:null,verified:null};render();return labels;
  });
  assert.match(result[0],/248\/248 finalized payouts indexed/);assert.match(result[1],/2\/3 finalized payouts indexed/);assert.match(result[2],/coverage unavailable/i);
 }finally{await browser.close();}
});
