import test from 'node:test';
import assert from 'node:assert/strict';
import {readFile} from 'node:fs/promises';
import {chromium} from '@playwright/test';

// Real shell markup, page renderer and complete stylesheet order; no API or wallet.
async function fixture() {
  const html=(await readFile(new URL('../index.html',import.meta.url),'utf8'))
    .replace(/<script\b[^>]*>[\s\S]*?<\/script>/g,'')
    .replace('</head>','<link rel="stylesheet" href="/styles/network-disclosure.css"></head>');
  const browser=await chromium.launch();
  const page=await browser.newPage();
  await page.route('**/*',async route=>{
    const url=new URL(route.request().url());
    if(url.origin!=='https://local-ui.test')return route.abort();
    if(url.pathname==='/')return route.fulfill({contentType:'text/html',body:html});
    try {
      const body=await readFile(new URL('..'+url.pathname,import.meta.url));
      const type=url.pathname.endsWith('.css')?'text/css':url.pathname.endsWith('.js')?'text/javascript':url.pathname.endsWith('.svg')?'image/svg+xml':'application/octet-stream';
      return route.fulfill({contentType:type,body});
    } catch {return route.fulfill({status:404,body:''});}
  });
  await page.goto('https://local-ui.test/',{waitUntil:'load'});
  await page.evaluate(async()=>{
    document.body.classList.add('product-experience-style','workspace-ready','page-route');
    const {mountCalloutsPage}=await import('/src/features/callouts/page-markup.js');
    const {mountNetworkDisclosure}=await import('/src/features/shared/network-disclosure.js');
    mountCalloutsPage();mountNetworkDisclosure({cluster:'devnet'});
  });
  return {browser,page};
}

test('filled Calls and Portfolio actions retain dark readable text across viewport sizes',async()=>{
  const {browser,page}=await fixture();
  try {
    for(const width of [320,390,900,1280]) {
      await page.setViewportSize({width,height:844});
      for(const [route,selector] of [['callouts','#callouts .primary-button'],['my-launches','#portfolio-holdings-disconnected .primary-button']]) {
        await page.evaluate(route=>{document.body.classList.remove('page-route-callouts','page-route-my-launches');document.body.classList.add('page-route-'+route);},route);
        const colors=await page.locator(selector).evaluate(el=>{
          const s=getComputedStyle(el);
          const luminance=value=>value.match(/[\d.]+/g).slice(0,3).map(Number).map(n=>n/255)
            .map(n=>n<=0.04045?n/12.92:((n+0.055)/1.055)**2.4)
            .reduce((sum,n,i)=>sum+n*[0.2126,0.7152,0.0722][i],0);
          const a=luminance(s.color),b=luminance(s.backgroundColor);
          return {contrast:(Math.max(a,b)+0.05)/(Math.min(a,b)+0.05),dark:a<b};
        });
        assert.ok(colors.dark&&colors.contrast>=4.5,`${route} at ${width}px: ${JSON.stringify(colors)}`);
      }
    }
  } finally {await browser.close();}
});

test('header contains wrapped network and wallet controls without covering page content',async()=>{
  const {browser,page}=await fixture();
  try {
    for(const width of [320,390,900,1280]) {
      await page.setViewportSize({width,height:844});
      for(const extras of [false,true]) {
        await page.evaluate(extras=>{
          document.querySelector('#header-extra-test')?.remove();
          if(extras)document.querySelector('.top-actions').insertAdjacentHTML('afterbegin','<a id="header-extra-test" class="header-buy-rich" href="/rich">Buy $RICH</a>');
        },extras);
        const state=await page.evaluate(()=>{
          const header=document.querySelector('.topbar'),bounds=header.getBoundingClientRect();
          const boxes=[...header.querySelectorAll('button,a')].filter(el=>el.getClientRects().length&&getComputedStyle(el).visibility!=='hidden')
            .map(el=>({label:el.textContent.trim()||el.getAttribute('aria-label'),box:el.getBoundingClientRect().toJSON()}));
          return {bounds:bounds.toJSON(),boxes,overflow:document.documentElement.scrollWidth-innerWidth};
        });
        assert.ok(state.overflow<=1,`page overflow at ${width}px`);
        for(const {label,box} of state.boxes) {
          assert.ok(box.top>=state.bounds.top-1&&box.bottom<=state.bounds.bottom+1,`${label} outside header at ${width}px (extra=${extras}): ${JSON.stringify(state)}`);
          if(width<=700)assert.ok(box.height>=44,`${label} touch target is ${box.height}px at ${width}px`);
        }
      }
    }
  } finally {await browser.close();}
});
