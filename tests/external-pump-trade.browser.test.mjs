import test from 'node:test';
import {readFile} from 'node:fs/promises';
import {chromium,expect} from '@playwright/test';

for(const width of [1280,390])test(`unregistered Pump token keeps native trade controls at ${width}px`,async()=>{
  const browser=await chromium.launch();
  try {
    const page=await browser.newPage({viewport:{width,height:850}});
    await page.route('https://trading.test/**',async route=>{
      const path=new URL(route.request().url()).pathname;
      if(path==='/')return route.fulfill({contentType:'text/html',body:'<link rel="stylesheet" href="/styles/growth-features.css"><section id="coin-page"><div id="trade-panel"><button id="buy">Buy in wallet</button><button id="sell">Sell in wallet</button></div></section>'});
      return route.fulfill({contentType:path.endsWith('.css')?'text/css':'text/javascript',body:await readFile(new URL('..'+path,import.meta.url))});
    });
    await page.goto('https://trading.test/');
    await page.evaluate(async()=>{
      const {mountExternalTokenMode}=await import('/src/features/coin/external-token.js');
      mountExternalTokenMode({apiRequest:async()=>({available:false,data:{status:'unsupported-cluster'}})});
      globalThis.showToken=(mint,market)=>{
        dispatchEvent(new Event('funded:coin-facts-loading'));
        document.body.classList.add('coin-external');
        dispatchEvent(new CustomEvent('funded:coin-facts',{detail:{mint,launch:null}}));
        dispatchEvent(new CustomEvent('funded:coin-market-facts',{detail:{mint,market}}));
      };
      showToken('33NPS7SsXjrY81c3dmKj1y8PFPtNLr3foCnZ3kJJFZzf',{complete:false,migrated:false});
    });
    await expect(page.locator('#buy')).toBeVisible();
    await expect(page.locator('#sell')).toBeVisible();
    // Switching to an unsupported token must clear the previous route's state.
    await page.evaluate(()=>showToken('11111111111111111111111111111111',{complete:null,migrated:false}));
    await expect(page.locator('#buy')).toBeHidden();
    await page.evaluate(()=>showToken('33NPS7SsXjrY81c3dmKj1y8PFPtNLr3foCnZ3kJJFZzf',{complete:true,migrated:true}));
    await expect(page.locator('#buy')).toBeVisible();
    await page.evaluate(()=>showToken('33NPS7SsXjrY81c3dmKj1y8PFPtNLr3foCnZ3kJJFZzf',{complete:true,migrated:false}));
    await expect(page.locator('#buy')).toBeHidden();
  }finally{await browser.close();}
});
