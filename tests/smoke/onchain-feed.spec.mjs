import {test,expect} from '@playwright/test';

// Real token controller/cache/renderers with controlled finalized display data.
// All other APIs are unavailable; no wallet, transaction or provider is used.
test('streamed token snapshots refresh populated prices without changing their visual roles',async({page,baseURL})=>{
  const settings=await (await page.request.get('/build-settings.json')).json();
  const mint=settings.publicIdentity.fundedMint,cluster=settings.cluster;
  // Non-program Mainnet has no funded swap pool, so coin-loading.js routes the mint through the
  // indexed external-market path and never reads this on-chain snapshot. Exercised on Devnet/program builds.
  test.skip(cluster==='mainnet-beta'&&!settings.publicIdentity.fundedPool,'on-chain snapshot path is not used by non-program Mainnet');
  let quote=30;
  await page.addInitScript(()=>{
    window.__coinFeedFacts=[];
    window.addEventListener('funded:coin-facts',event=>window.__coinFeedFacts.push({mint:event.detail?.mint,error:Boolean(event.detail?.error)}));
  });
  const snapshot=()=>({mint,cluster,slot:quote,source:'finalized-account-batch',
    freshness:{cluster,sourceSlot:quote,commitment:'finalized',observedAt:Date.now(),indexedAt:Date.now()},
    mintInfo:{value:{owner:'TokenkegQfeZyiNwAJbNbGKPFXCWuBvf9Ss623VQ5DA',data:{parsed:{info:{isInitialized:true,decimals:6,supply:'1000000000000000',mintAuthority:null,freezeAuthority:null}}}}},
    curve:{mint,complete:false,virtualTokenReserves:1000000000,virtualQuoteReservesSol:quote,realTokenReserves:500000000,realQuoteReservesSol:quote,quoteMint:'So11111111111111111111111111111111111111112',creator:'11111111111111111111111111111111',slot:quote},pool:null});
  const origin=new URL(baseURL).origin;
  await page.route('**/*',route=>{
    const url=new URL(route.request().url());
    if(url.origin!==origin)return route.abort();
    if(url.pathname==='/api/fee-policy')return route.fulfill({contentType:'application/json',body:'{"revision":0}'});
    if(url.pathname===`/api/tokens/${mint}/onchain`)return route.fulfill({contentType:'application/json',body:JSON.stringify(snapshot())});
    if(url.pathname==='/api/market/sol-usd')return route.fulfill({contentType:'application/json',body:JSON.stringify({priceUsd:150,observedAt:new Date().toISOString()})});
    if(url.pathname.startsWith('/api/'))return route.fulfill({status:503,contentType:'application/json',body:'{"error":"Unavailable in display test"}'});
    return route.continue();
  });
  let push;
  await page.routeWebSocket('**/api/live',socket=>{push=body=>socket.send(JSON.stringify({op:'snap',path:`/api/tokens/${mint}/onchain`,at:Date.now(),maxAgeMs:30000,freshness:body.freshness,body}));});
  await page.goto(`/token/${mint}`);
  await expect(page.locator('body')).toHaveAttribute('data-bootstrap-state','ready');
  await expect(page.locator('#coin-price')).toHaveText(/\d/,{timeout:20000});
  await expect.poll(()=>page.evaluate(m=>window.__coinFeedFacts.some(row=>row.mint===m&&!row.error),mint),{timeout:20000}).toBe(true);
  const before=await page.locator('#coin-price').textContent();
  const roles=await page.locator('#coin-price').evaluate(el=>({color:getComputedStyle(el).color,font:getComputedStyle(el).fontFamily}));
  quote=60;await expect.poll(()=>typeof push).toBe('function');push(snapshot());
  await expect(page.locator('#coin-price')).not.toHaveText(before);
  await expect(page.locator('#coin-price')).toHaveText(/\d/);
  const after=await page.locator('#coin-price').evaluate(el=>({color:getComputedStyle(el).color,font:getComputedStyle(el).fontFamily}));
  expect(after).toEqual(roles);
  for(const width of [320,390,900,1280]){
    await page.setViewportSize({width,height:900});
    expect(await page.evaluate(()=>document.documentElement.scrollWidth<=innerWidth+1)).toBe(true);
    expect(await page.locator('#coin-price').evaluate(el=>({color:getComputedStyle(el).color,font:getComputedStyle(el).fontFamily}))).toEqual(roles);
  }
});
