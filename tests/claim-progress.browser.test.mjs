import test from 'node:test';
import assert from 'node:assert/strict';
import {readFile} from 'node:fs/promises';
import {randomUUID} from 'node:crypto';
import {chromium,expect} from '@playwright/test';
import {createServer} from 'vite';

test('a bound unusable X approval shows a retained-original block through actual HTTP and wallet wrapper without another approval',async t=>{
 const server=await createServer({server:{host:'127.0.0.1',port:0},logLevel:'silent'});t.after(()=>server.close());await server.listen();
 const browser=await chromium.launch();
 try{
  const page=await browser.newPage();
  const shell=await readFile(new URL('../index.html',import.meta.url),'utf8');
  const styles=[...shell.matchAll(/<link[^>]*rel="stylesheet"[^>]*>/g)].map(match=>match[0]).join('\n');
  const dialog=shell.match(/<dialog class="info-dialog x-claim-dialog"[\s\S]*?<\/dialog>/)[0];
  const mint='11111111111111111111111111111111';
  await page.route('**/unusable-fixture',route=>route.fulfill({contentType:'text/html',body:`<meta name="viewport" content="width=device-width,initial-scale=1">${styles}<body class="page-route page-route-payments product-experience-style"><main id="main-content"><p id="sol-claim-status"></p><input id="sol-claim-id" value="original"><div id="sol-claim-list"><div data-claim-id="original" data-mint="${mint}" data-claim-scope="per-mint-v3"></div></div></main>${dialog}</body>`}));
  let requests=0;
  for(const status of [409,200])for(const bound of [true,false]){
   await page.route('**/v3-x-claim-batch/execute',route=>{requests++;return route.fulfill({status,contentType:'application/json',body:JSON.stringify({status:'verification-pending',code:'X_WALLET_ORIGINAL_PENDING',originalOnly:true,mint,wallet:bound?'W':'other-wallet',blockingOriginalStatus:'wallet-approval-unusable',retryable:false,walletSignatureRetained:true,authoritySigningStarted:false,error:'Retain the original receipt.'})});});
   await page.goto(`http://127.0.0.1:${server.httpServer.address().port}/unusable-fixture`);
   await page.evaluate(async()=>{
    const {createRewardIdentityController}=await import('/src/app/controllers/reward-identity.js');
    const {apiRequest}=await import('/client.js');
    const button=document.querySelector('#sol-claim-submit');button.hidden=false;button.disabled=false;
    (await import('/src/features/rewards/x-claim-dialog.js')).openXClaimDialog();
    window.approvals=0;window.blockhashReads=0;window.refreshes=0;
    const provider={signTransaction:()=>{window.approvals++;throw Error('Unexpected new approval');}};
    const controller=createRewardIdentityController({captureWalletSession:()=>({address:'W',provider}),walletSignIn:{ensure:async()=>true},assertWalletSessionCurrent(){},syncXClaimFlow(){},refreshXClaims:async()=>{window.refreshes++;},getTradePreviewConnection:async()=>{window.blockhashReads++;throw Error('Unexpected blockhash read');},apiRequest});
    await controller.submitV3XClaim();
   });
   if(bound){
    await expect(page.locator('.claim-result')).toContainText('Saved approval needs review');
    await expect(page.locator('.claim-result')).toContainText('retained');
    await expect(page.locator('.claim-result')).toContainText('A new approval requires separate authorization');
    await expect(page.locator('.claim-result')).not.toContainText('server may still finish');
    await expect(page.locator('.claim-result')).not.toContainText('Refresh Rewards');
   }else await expect(page.locator('.claim-result.pending')).toContainText('The server may still finish');
   assert.deepEqual(await page.evaluate(()=>({approvals:window.approvals,blockhashReads:window.blockhashReads,refreshes:window.refreshes})),{approvals:0,blockhashReads:0,refreshes:0});
   await expect(page.locator('.claim-result.paid')).toHaveCount(0);
   await expect(page.locator('#sol-claim-submit')).toBeEnabled();
   if(bound&&status===409)for(const width of [320,390,900,1280]){
    await page.setViewportSize({width,height:900});
    const visual=await page.locator('#sol-claim-progress').evaluate(node=>{
     const style=getComputedStyle(node),label=node.querySelector('.claim-result strong'),blocked=node.querySelector('.claim-step.failed'),done=node.querySelector('.claim-step.done');
     return{overflow:document.documentElement.scrollWidth>innerWidth,labelColor:getComputedStyle(label).color,blockedColor:getComputedStyle(blocked).color,doneColor:getComputedStyle(done).color,border:style.border,borderRadius:style.borderRadius,background:style.backgroundColor,buttonHeight:document.querySelector('#sol-claim-submit').getBoundingClientRect().height};
    });
    assert.equal(visual.overflow,false);assert.notEqual(visual.blockedColor,visual.doneColor);assert(visual.buttonHeight>=44);
    console.log(JSON.stringify({scope:'Saved X approval needs review',width,...visual}));
    await page.screenshot({path:`tmp/x-claim-unusable-${width}.png`,fullPage:true});
   }
   await page.unroute('**/v3-x-claim-batch/execute');
  }
  assert.equal(requests,4,'Each outcome must stop after one request');
 }finally{await browser.close();}
});

test('a timed-out X claim keeps unverified payout confirmation pending',async t=>{
 const server=await createServer({configFile:false,cacheDir:'tmp/w9-vite-'+randomUUID(),server:{host:'127.0.0.1',port:0},logLevel:'silent'});t.after(()=>server.close());await server.listen();
 const browser=await chromium.launch();
 try{
  const page=await browser.newPage();
  // Use the actual dependency transform: wallet-claim imports bare bs58.
  await page.route('**/claim-progress-fixture',route=>route.fulfill({contentType:'text/html',body:'<div id="progress"></div>'}));
  await page.goto(`http://127.0.0.1:${server.httpServer.address().port}/claim-progress-fixture`);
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
  assert(requests.length>0);
  for(const [index,request] of requests.entries())assert.deepEqual(request,{path:`/api/tokens/M/v3-x-claim-batch/${index?'status':'execute'}`,body:{expectedReceivingWallet:'W'}});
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
  assert.deepEqual(await page.evaluate(()=>window.requests),[{path:'/api/tokens/M/v3-x-claim-batch/execute',body:{expectedReceivingWallet:'W'}}]);
 }finally{await browser.close();}
});

test('the X controller keeps retained originals and stopped wallet approvals pending without retrying',async t=>{
 const server=await createServer({server:{host:'127.0.0.1',port:0},logLevel:'silent'});t.after(()=>server.close());await server.listen();
 const browser=await chromium.launch();
 try{
  const page=await browser.newPage();
  await page.route('**/original-pending-fixture',route=>route.fulfill({contentType:'text/html',body:'<button id="sol-claim-submit">Claim</button><p id="sol-claim-status"></p><input id="sol-claim-id" value="original"><div id="sol-claim-list"><div data-claim-id="original" data-mint="M" data-claim-scope="per-mint-v3"></div></div><div id="sol-claim-progress"></div>'}));
  await page.goto(`http://127.0.0.1:${server.httpServer.address().port}/original-pending-fixture`);
  for(const code of ['X_WALLET_CLAIM_PENDING','X_WALLET_APPROVAL_STOPPED','X_WALLET_ORIGINAL_PENDING']){
   await page.evaluate(async code=>{
    const {createRewardIdentityController}=await import('/src/app/controllers/reward-identity.js');
    window.requests=0;window.refreshes=0;
    const controller=createRewardIdentityController({captureWalletSession:()=>({address:'W'}),walletSignIn:{ensure:async()=>true},
     assertWalletSessionCurrent(){},syncXClaimFlow(){},refreshXClaims:async()=>{window.refreshes++;},
     apiRequest:async()=>{window.requests++;throw Object.assign(Error('Retain the same original receipt for verification.'),{code,originalOnly:true});}});
    await controller.submitV3XClaim();
   },code);
   await expect(page.locator('.claim-result.pending')).toContainText('Claim status pending');
   await expect(page.locator('.claim-result.failed,.claim-result.paid')).toHaveCount(0);
   await expect(page.locator('.claim-step').nth(1)).toHaveClass('claim-step pending');
   await expect(page.locator('.claim-step').nth(2)).toHaveClass('claim-step pending');
   assert.equal(await page.evaluate(()=>window.requests),1,'A pending original cannot trigger an automatic retry');
   assert.equal(await page.evaluate(()=>window.refreshes),0);
  }
 }finally{await browser.close();}
});

test('X preparation asks for wallet approval only when the prepared transaction reaches the wallet',async t=>{
 const server=await createServer({server:{host:'127.0.0.1',port:0},logLevel:'silent'});t.after(()=>server.close());await server.listen();
 const browser=await chromium.launch();
 try{
  const page=await browser.newPage();
  const shell=await readFile(new URL('../index.html',import.meta.url),'utf8'),styles=[...shell.matchAll(/<link[^>]*rel="stylesheet"[^>]*>/g)].map(match=>match[0]).join('\n'),dialog=shell.match(/<dialog class="info-dialog x-claim-dialog"[\s\S]*?<\/dialog>/)[0];
  await page.route('**/approval-stage-fixture',route=>route.fulfill({contentType:'text/html',body:`<meta name="viewport" content="width=device-width,initial-scale=1">${styles}<body class="page-route page-route-payments product-experience-style"><main id="main-content"><p id="sol-claim-status"></p><input id="sol-claim-id" value="original"><div id="sol-claim-list"><div data-claim-id="original" data-mint="M" data-claim-scope="per-mint-v3"></div></div></main>${dialog}</body>`}));
  await page.goto(`http://127.0.0.1:${server.httpServer.address().port}/approval-stage-fixture`);await page.clock.install();
  await page.evaluate(async()=>{
   const {createRewardIdentityController}=await import('/src/app/controllers/reward-identity.js');
   const button=document.querySelector('#sol-claim-submit');button.hidden=false;button.disabled=false;
   (await import('/src/features/rewards/x-claim-dialog.js')).openXClaimDialog();
   window.requests=0;window.approvals=0;window.ready=false;
   const transaction={feePayer:'W',serialize:()=>new Uint8Array([1])};
   const provider={signTransaction:async()=>{window.approvals++;return await new Promise(resolve=>{window.approve=()=>resolve(transaction);});}};
   const controller=createRewardIdentityController({captureWalletSession:()=>({address:'W',provider}),walletSignIn:{ensure:async()=>true},
    assertWalletSessionCurrent(){},syncXClaimFlow(){},getSolana:async()=>({Transaction:{from:()=>transaction}}),
    base64ToBytes:()=>new Uint8Array([0]),bytesToBase64:()=> 'inert-approved-transaction',
    getTradePreviewConnection:async()=>({getLatestBlockhash:async()=>new Promise(resolve=>{window.prepared=()=>resolve({blockhash:'inert-hash'});})}),
    apiRequest:async(_path,options)=>{
     window.requests++;
     if(options.body.walletSignedTransaction)return await new Promise(resolve=>{window.complete=()=>resolve({data:{status:'verification-pending',originalOnly:true,mint:'M',wallet:'W',error:'Retain the original receipt.'}});});
     return{data:window.ready?{status:'awaiting-wallet-signature',mode:'x-recipient-wallet-v1',phase:'reserve',mint:'M',wallet:'W',recipient:'W',feePayer:'W',accountRentPayer:'A',walletApprovalId:'a'.repeat(64),transaction:'inert-prepared-transaction',quotedNetworkFeeLamports:'10000',maximumNetworkFeeLamports:'5010000',maximumPriorityFeeLamports:'5000000',maximumWalletDebitLamports:'5010000',authorityAccountRentLamports:'1000'}:{status:'verifying',retryable:true}};
    }});
   window.claim=controller.submitV3XClaim();
  });
  await expect(page.locator('#sol-claim-status')).toContainText('Verifying your X rewards on-chain');
  await expect(page.locator('#sol-claim-status')).not.toContainText('Approve');
  assert.equal(await page.evaluate(()=>window.approvals),0);
  await page.evaluate(()=>{window.ready=true;});await page.clock.fastForward(1001);
  await page.waitForFunction(()=>typeof window.prepared==='function');
  await expect(page.locator('#sol-claim-status')).toContainText('Preparing reward reserve');
  await expect(page.locator('#sol-claim-status')).not.toContainText('Approve');
  assert.equal(await page.evaluate(()=>window.approvals),0);
  await page.evaluate(()=>window.prepared());
  await page.waitForFunction(()=>window.approvals===1);
  await expect(page.locator('#sol-claim-status')).toContainText('Approve');
  await expect(page.locator('#sol-claim-status')).toContainText('reward reserve');
  for(const width of [320,390,900,1280]){
   await page.setViewportSize({width,height:900});
   const visual=await page.locator('#sol-claim-progress').evaluate(node=>({overflow:document.documentElement.scrollWidth>innerWidth,border:getComputedStyle(node).borderTopWidth,buttonHeight:document.querySelector('#sol-claim-submit').getBoundingClientRect().height}));
   assert.equal(visual.overflow,false);assert.equal(visual.border,'1px');assert(visual.buttonHeight>=44);
  }
  await page.evaluate(()=>window.approve());await page.waitForFunction(()=>typeof window.complete==='function');
  await expect(page.locator('#sol-claim-status')).toContainText('Verifying your approved reward reserve transaction on-chain');
  await expect(page.locator('#sol-claim-status')).not.toContainText('Approve the claim');
  await page.evaluate(()=>window.complete());await page.evaluate(()=>window.claim);
  await expect(page.locator('.claim-result.pending')).toContainText('Retain the original receipt');
  await expect(page.locator('.claim-step').nth(2)).toHaveClass('claim-step pending');
  assert.equal(await page.evaluate(()=>window.approvals),1);
 }finally{await browser.close();}
});
