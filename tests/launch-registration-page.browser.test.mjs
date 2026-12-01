import test from 'node:test';
import {readFile} from 'node:fs/promises';
import {chromium,expect} from '@playwright/test';
const mint='33NPS7SsXjrY81c3dmKj1y8PFPtNLr3foCnZ3kJJFZzf',signature='1'.repeat(88);
async function fixture(width=1280){
  const browser=await chromium.launch(),page=await browser.newPage({viewport:{width,height:900}});
  await page.route('https://launch.test/**',async route=>{
    const path=new URL(route.request().url()).pathname;
    if(path==='/api/launches')return route.fulfill({contentType:'application/json',body:'[]'});
    if(path==='/')return route.fulfill({contentType:'text/html',body:'<section id="launch"><input id="token-image"><div id="token-image-picker"></div><div id="launch-status"></div></section><section id="my-launches"><div class="portfolio-launches-heading"></div></section>'});
    return route.fulfill({contentType:'text/javascript',body:await readFile(new URL('..'+path,import.meta.url))});
  });
  await page.goto('https://launch.test/');return{browser,page};
}
for(const width of [1280,390])test(`launch registration recovery stays on Launch and survives refresh in Portfolio at ${width}px`,async()=>{
  const {browser,page}=await fixture(width);
  try{
    await page.evaluate(({mint,signature})=>{
      localStorage.setItem('funded.launch.journal.v1',JSON.stringify([{id:'test-launch',mint,name:'TESTING 3',symbol:'TEST3',payer:mint,cluster:'devnet',state:'registration-pending',signature,events:[{step:'launch',state:'confirmed',signature}]}]));
      localStorage.setItem('funded.launch.'+mint,JSON.stringify({mint,creatorWallet:mint}));
    },{mint,signature});
    const mount=()=>page.evaluate(async()=>{await import('/adoption-ui.js');});
    await mount();
    await expect(page.locator('#launch [aria-label="Unfinished launch receipts"] button')).toBeVisible();
    await expect(page.locator('#my-launches [aria-label="Unfinished launch receipts"] button')).toBeVisible();
    await page.evaluate(()=>dispatchEvent(new CustomEvent('funded:launch-registration-state',{detail:{id:'test-launch',pending:true}})));
    await expect(page.locator('#launch [aria-label="Unfinished launch receipts"] button')).toBeDisabled();
    await expect(page.locator('#my-launches [aria-label="Unfinished launch receipts"] button')).toBeDisabled();
    await page.evaluate(()=>dispatchEvent(new CustomEvent('funded:launch-registration-state',{detail:{id:'test-launch',pending:false}})));
    await page.locator('#launch [aria-label="Unfinished launch receipts"] button').click();
    await page.evaluate(()=>dispatchEvent(new CustomEvent('funded:recovery-result',{detail:{id:'test-launch',pending:true,message:'Checking registration…'}})));
    await expect(page.locator('#launch [aria-label="Unfinished launch receipts"] button')).toBeDisabled();
    await expect(page.locator('#my-launches [aria-label="Unfinished launch receipts"] button')).toBeDisabled();
    await page.reload();await mount();
    await expect(page.locator('#my-launches [aria-label="Unfinished launch receipts"] button')).toBeEnabled();
    await page.evaluate(async()=>{const {recordLaunchEvent}=await import('/launch-journal.js');recordLaunchEvent('test-launch',{state:'completed'});});
    await expect(page.locator('#launch [aria-label="Unfinished launch receipts"]')).toBeHidden();
    await expect(page.locator('#my-launches [aria-label="Unfinished launch receipts"]')).toBeHidden();
  }finally{await browser.close();}
});
test('an unregistered launch cannot open a launch success dialog',async()=>{
  const {browser,page}=await fixture();
  try{
    await page.evaluate(async({mint,signature})=>{const {showLaunchSuccess}=await import('/src/features/launch/success-dialog.js');showLaunchSuccess({mint,signature,name:'QA',symbol:'QA',registered:false});},{mint,signature});
    await expect(page.locator('#launch-success-dialog')).toHaveCount(0);
    await page.evaluate(async({mint,signature})=>{const {showLaunchSuccess}=await import('/src/features/launch/success-dialog.js');showLaunchSuccess({mint,signature,name:'QA',symbol:'QA',registered:true});},{mint,signature});
    await expect(page.locator('#launch-success-dialog')).toBeVisible();
  }finally{await browser.close();}
});
