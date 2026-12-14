import test from 'node:test';
import assert from 'node:assert/strict';
import {readFile} from 'node:fs/promises';
import {createServer} from 'vite';
import {chromium,expect} from '@playwright/test';

test('confirmed-buy call prompt ignores legacy opt-out and reopens after each dismissal without posting automatically',async()=>{
 const server=await createServer({server:{host:'127.0.0.1',port:0},logLevel:'silent'});await server.listen();
 let browser;
 try{
  browser=await chromium.launch();
  const page=await browser.newPage(),errors=[];page.on('pageerror',error=>errors.push(error.message));
  const shell=await readFile(new URL('../index.html',import.meta.url),'utf8');
  const styles=[...shell.matchAll(/<link[^>]*rel="stylesheet"[^>]*>/g)].map(m=>m[0]).join('\n');
  await page.route('**/post-buy-prompt-fixture',route=>route.fulfill({contentType:'text/html',body:`<meta name="viewport" content="width=device-width,initial-scale=1">${styles}<body><main id="main-content"><form id="coin-chat-form"><textarea maxlength="280"></textarea></form></main></body>`}));
  for(const width of [320,390,1280]){
   await page.setViewportSize({width,height:900});
   await page.goto(`http://127.0.0.1:${server.httpServer.address().port}/post-buy-prompt-fixture`);
   await page.evaluate(async()=>{
    const mint='11111111111111111111111111111111';
    const {rememberTokenIdentity}=await import('/src/features/shared/token-identity.js');rememberTokenIdentity(mint,{symbol:'TEST6'});
    const {showPostBuyCall}=await import('/src/features/callouts/post-buy-call.js');
    localStorage.setItem('funded.postBuyCall.off','1');window.posts=0;
    document.querySelector('#coin-chat-form').addEventListener('submit',event=>{event.preventDefault();window.posts++;});
    window.offer=()=>showPostBuyCall({mint,symbol:'TEST6',app:{getCoinMintAddress:()=>mint}});
    window.offer();
   });
   const dialog=page.getByRole('dialog',{name:'Call $TEST6 now?'});
   await expect(dialog).toBeVisible();await expect(dialog.getByRole('checkbox')).toHaveCount(0);
   await dialog.getByRole('button',{name:'Not now'}).click();await expect(dialog).toHaveCount(0);
   await page.evaluate(()=>window.offer());await expect(dialog).toBeVisible();
   await page.keyboard.press('Escape');await expect(dialog).toHaveCount(0);
   await page.evaluate(()=>window.offer());await expect(dialog).toBeVisible();
   assert.equal(await page.evaluate(()=>window.posts),0);
   const layout=await dialog.evaluate(el=>({width:el.getBoundingClientRect().width,scrollWidth:el.scrollWidth,
    clientWidth:el.clientWidth,overflow:document.documentElement.scrollWidth>innerWidth,
    heights:[...el.querySelectorAll('button')].map(b=>b.getBoundingClientRect().height)}));
   assert.equal(layout.overflow,false);assert(layout.width<=width);assert(layout.scrollWidth<=layout.clientWidth+1);
   assert(layout.heights.every(h=>h>=43.9));
   await dialog.getByRole('button',{name:'Call now'}).click();await expect(dialog).toHaveCount(0);
   assert.equal(await page.evaluate(()=>window.posts),1);
   assert.equal(await page.evaluate(()=>localStorage.getItem('funded.postBuyCall.off')),'1');
   await page.evaluate(()=>window.offer());await expect(dialog).toBeVisible();
   await page.keyboard.press('Escape');
  }
  assert.deepEqual(errors,[]);
 }finally{await browser?.close();await server.close();}
});
