import test from 'node:test';
import assert from 'node:assert/strict';
import {readFile} from 'node:fs/promises';
import {chromium,expect} from '@playwright/test';

const shell=await readFile(new URL('../index.html',import.meta.url),'utf8');
const styles=[...shell.matchAll(/<link[^>]*rel="stylesheet"[^>]*>/g)].map(match=>match[0]).join('\n');
for(const width of [320,390,900,1280])test(`bonus standings preserve unknown states and exact USD scores at ${width}px`,async()=>{
 const browser=await chromium.launch();const page=await browser.newPage({viewport:{width,height:900}});
 try{
  await page.route('**/*',async route=>{
   const path=new URL(route.request().url()).pathname;
   if(path==='/')return route.fulfill({contentType:'text/html',body:`<!doctype html><html><head><meta name="viewport" content="width=device-width,initial-scale=1">${styles}</head><body><main id="bonuses"></main></body></html>`});
   try{return route.fulfill({contentType:path.endsWith('.css')?'text/css':'text/javascript',body:await readFile(new URL('..'+path,import.meta.url),'utf8')});}
   catch{return route.fulfill({status:404,body:''});}
  });
  await page.goto('http://bonus.test/');
  await page.evaluate(async()=>{
   const view=await import('/src/features/fees/bonus-today-view.js');
   document.querySelector('main').innerHTML=view.BONUS_TODAY_MARKUP;
   window.showBonus=today=>view.renderTodayBonuses(document.querySelector('main'),{today,scoringBasis:'common-usd-v2'});
   window.showBonus({status:'indexing',traders:null,creators:null,referrals:null});
  });
  await expect(page.locator('[data-bonus-today-status]')).toContainText('Checking');
  assert.equal(await page.getByText('No candidate',{exact:true}).count(),0);
  assert.equal(await page.getByText('Checking rankings',{exact:true}).count(),9);
  assert.equal(await page.evaluate(()=>document.documentElement.scrollWidth>innerWidth),false);
  await page.evaluate(()=>window.showBonus({status:'observed',traders:[],referrals:[],creators:[{rank:1,wallet:'8ZCtLWxvBGwniEgybr1k89wS9NSaKrgxF4kPDvGvn1Wk',scoreUsdMicros:'1234567'}]}));
  await expect(page.locator('[data-bonus-category="creators"] .bonus-podium-amount').first()).toHaveText('$1.234567');
  assert.equal(await page.getByText('No candidate',{exact:true}).count(),8);
 }finally{await browser.close();}
});
