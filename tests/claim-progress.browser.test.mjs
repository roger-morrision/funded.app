import test from 'node:test';
import assert from 'node:assert/strict';
import {readFile} from 'node:fs/promises';
import {chromium,expect} from '@playwright/test';
import {createServer} from 'vite';

test('a timed-out X claim keeps unverified payout confirmation pending',async()=>{
 const browser=await chromium.launch();
 try{
  const page=await browser.newPage();
  await page.route('http://claim-progress.test/**',async route=>{
   const path=new URL(route.request().url()).pathname;
   if(path==='/')return route.fulfill({contentType:'text/html',body:'<div id="progress"></div>'});
   return route.fulfill({contentType:'text/javascript',body:await readFile(new URL('..'+path,import.meta.url),'utf8')});
  });
  await page.goto('http://claim-progress.test/');
  await page.clock.install();
  await page.evaluate(async()=>{
   const {createClaimProgress}=await import('/src/features/rewards/claim-progress.js');
   const {walletPaying}=await import('/src/features/shared/wallet-claim.js');
   window.approvals=0;window.progress=createClaimProgress(document.querySelector('#progress'));
   window.progress.start();window.progress.step('server');
   window.claim=walletPaying(async()=>({data:{status:'verifying',retryable:true}}),()=>{window.approvals++;throw Error('No prepared claim');})('/claim')
    .catch(error=>window.progress.fail(error.message));
  });
  await page.clock.fastForward(120001);
  await page.evaluate(()=>window.claim);
  await expect(page.locator('.claim-result')).toContainText('Claim verification is still running');
  await expect(page.locator('.claim-step').nth(0)).toHaveClass('claim-step done');
  await expect(page.locator('.claim-step').nth(1)).toHaveClass('claim-step failed');
  await expect(page.locator('.claim-step').nth(2)).toHaveClass('claim-step pending');
  await expect(page.locator('.claim-step').nth(2).locator('.claim-step-mark')).toBeEmpty();
  assert.equal(await page.evaluate(()=>window.approvals),0);
  await expect(page.locator('#progress')).toHaveAttribute('data-running','false');
  for(const [step,index] of [['wallet',0],['server',1],['finalize',2]]){
   await page.evaluate(step=>{window.progress.start();window.progress.step(step);window.progress.fail('Claim could not be verified');},step);
   for(let at=0;at<3;at++)await expect(page.locator('.claim-step').nth(at)).toHaveClass(`claim-step ${at<index?'done':at===index?'failed':'pending'}`);
  }
  await page.evaluate(()=>{window.progress.start();window.progress.success({amountLamports:'1',signature:'proof'});});
  await expect(page.locator('.claim-step.done')).toHaveCount(3);
  await expect(page.locator('.claim-result.paid')).toContainText('Finalized on Solana and verified');
 }finally{await browser.close();}
});

test('the X controller reports a browser timeout as pending without claiming failure or payment',async t=>{
 const server=await createServer({server:{host:'127.0.0.1',port:0},logLevel:'silent'});t.after(()=>server.close());await server.listen();
 const browser=await chromium.launch();
 try{
  const page=await browser.newPage();
  const shell=await readFile(new URL('../index.html',import.meta.url),'utf8');
  const styles=[...shell.matchAll(/<link[^>]*rel="stylesheet"[^>]*>/g)].map(match=>match[0]).join('\n');
  const dialog=shell.match(/<dialog class="info-dialog x-claim-dialog"[\s\S]*?<\/dialog>/)[0];
  await page.route('**/progress-fixture',route=>route.fulfill({contentType:'text/html',body:`<meta name="viewport" content="width=device-width,initial-scale=1">${styles}<body class="page-route page-route-payments product-experience-style"><main id="main-content"><p id="sol-claim-status"></p><input id="sol-claim-id" value="original"><div id="sol-claim-list"><div data-claim-id="original" data-mint="M" data-claim-scope="per-mint-v3"></div></div></main>${dialog}</body>`}));
  await page.goto(`http://127.0.0.1:${server.httpServer.address().port}/progress-fixture`);
  await page.clock.install();
  await page.evaluate(async()=>{
   const {createRewardIdentityController}=await import('/src/app/controllers/reward-identity.js');
   const button=document.querySelector('#sol-claim-submit');button.hidden=false;button.disabled=false;
   (await import('/src/features/rewards/x-claim-dialog.js')).openXClaimDialog();
   window.requests=[];window.refreshes=0;
   const controller=createRewardIdentityController({captureWalletSession:()=>({address:'W'}),walletSignIn:{ensure:async()=>true},
    assertWalletSessionCurrent(){},syncXClaimFlow(){},refreshXClaims:async()=>{window.refreshes++;},
    apiRequest:async(path,options)=>{window.requests.push({path,body:options.body});return{data:{status:'verifying',retryable:true}};}});
   window.claim=controller.submitV3XClaim();
  });
  await page.clock.fastForward(120001);await page.evaluate(()=>window.claim);
  await expect(page.locator('.claim-result.pending')).toContainText('Claim status pending');
  await expect(page.locator('.claim-result')).toContainText('Refresh Rewards');
  await expect(page.locator('.claim-result.failed,.claim-result.paid')).toHaveCount(0);
  await expect(page.locator('.claim-step').nth(2)).toHaveClass('claim-step pending');
  await expect(page.locator('.claim-step').nth(1)).toHaveClass('claim-step pending');
  await expect(page.locator('#sol-claim-submit')).toBeEnabled();
  const requests=await page.evaluate(()=>window.requests);
  assert(requests.length>0);assert(requests.every(item=>item.path==='/api/tokens/M/v3-x-claim-batch/execute'&&Object.keys(item.body).length===0));
  const completedRequests=requests.length;
  await page.clock.fastForward(60000);
  assert.equal(await page.evaluate(()=>window.requests.length),completedRequests,'The pending outcome must not silently resubmit a claim');
  for(const width of [390,1280]){
   await page.setViewportSize({width,height:900});
   const visual=await page.locator('#sol-claim-progress').evaluate(node=>{
    const pending=node.querySelector('.claim-step.pending'),done=node.querySelector('.claim-step.done');
    return{pendingColor:getComputedStyle(pending).color,doneColor:getComputedStyle(done).color,
     overflow:document.documentElement.scrollWidth>innerWidth,buttonHeight:document.querySelector('#sol-claim-submit').getBoundingClientRect().height};
   });
   assert.notEqual(visual.pendingColor,visual.doneColor);assert.equal(visual.overflow,false);assert(visual.buttonHeight>=44);
   console.log(JSON.stringify({scope:'X claim pending timeout',width,...visual}));
   await page.screenshot({path:`tmp/x-claim-pending-${width}.png`,fullPage:true});
  }
 }finally{await browser.close();}
});

test('a verified X payout stays paid when refreshing the Rewards list fails',async t=>{
 const server=await createServer({server:{host:'127.0.0.1',port:0},logLevel:'silent'});t.after(()=>server.close());await server.listen();
 const browser=await chromium.launch();
 try{
  const page=await browser.newPage();
  await page.route('**/paid-refresh-fixture',route=>route.fulfill({contentType:'text/html',body:'<button id="sol-claim-submit">Claim</button><p id="sol-claim-status"></p><input id="sol-claim-id" value="original"><div id="sol-claim-list"><div data-claim-id="original" data-mint="M" data-claim-scope="per-mint-v3"></div></div><div id="sol-claim-progress"></div>'}));
  await page.goto(`http://127.0.0.1:${server.httpServer.address().port}/paid-refresh-fixture`);
  await page.evaluate(async()=>{
   const {createRewardIdentityController}=await import('/src/app/controllers/reward-identity.js');
   window.requests=[];window.refreshes=0;
   const controller=createRewardIdentityController({captureWalletSession:()=>({address:'W'}),walletSignIn:{ensure:async()=>true},
    assertWalletSessionCurrent(){},syncXClaimFlow(){},APP_EXPLORER_QUERY:'?cluster=devnet',
    refreshXClaims:async()=>{window.refreshes++;throw Error('Rewards list temporarily unavailable');},
    apiRequest:async(path,options)=>{window.requests.push({path,body:options.body});return{data:{status:'paid',mint:'M',wallet:'W',
     amountLamports:'300',collections:['original'],payment:{signature:'original-finalized-payout',finalized:true,balanceDeltaVerified:true,amount:'300'}}};}});
   await controller.submitV3XClaim();
  });
  await expect(page.locator('.claim-result.paid')).toContainText('Finalized on Solana and verified');
  await expect(page.locator('.claim-result.paid a')).toHaveAttribute('href','https://explorer.solana.com/tx/original-finalized-payout?cluster=devnet');
  await expect(page.locator('.claim-result.failed,.claim-result.pending')).toHaveCount(0);
  await expect(page.locator('.claim-step.done')).toHaveCount(3);
  await expect(page.locator('#sol-claim-status')).toHaveText('X rewards paid and verified. Refresh Rewards to update the list.');
  await expect(page.locator('#sol-claim-submit')).toBeEnabled();
  assert.equal(await page.evaluate(()=>window.refreshes),1);
  assert.deepEqual(await page.evaluate(()=>window.requests),[{path:'/api/tokens/M/v3-x-claim-batch/execute',body:{}}]);
 }finally{await browser.close();}
});
