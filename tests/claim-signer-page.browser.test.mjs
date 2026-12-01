import test from 'node:test';
import assert from 'node:assert/strict';
import {chromium,expect} from '@playwright/test';
import {renderClaimSignerPage} from '../server/claim-signer-page.mjs';

test('launch policy presents structured details while signing the untouched original message',async()=>{
 const browser=await chromium.launch();
 try{
  const wallet='2actLkm7XNzh9d5cEt4VqkbA8Hgmdj6sfsMM8KexKZrP';
  const message='funded.app launch policy v1\n'+JSON.stringify({mint:wallet,creatorWallet:wallet,cluster:'devnet',developerLockSeconds:43200,protocolSplit:{operationsPercent:40,referralLevelPercents:[3,1.25,0.75],communityPercent:20,buybackPercent:25,agencyPercent:10},transaction:'a'.repeat(88)});
  const page=await browser.newPage({viewport:{width:390,height:844}});
  const errors=[];page.on('pageerror',error=>errors.push(error.message));
  let submitted;
  await page.route('http://claim.test/**',route=>{
   const path=new URL(route.request().url()).pathname;
   if(path.includes('sign-request'))return route.fulfill({json:{publicKey:wallet,message}});
   if(route.request().method()==='POST'){submitted=route.request().postDataJSON();return route.fulfill({json:{status:'complete'}});}
   return route.fulfill({contentType:'text/html',body:renderClaimSignerPage('a'.repeat(48)).html});
  });
  await page.addInitScript(wallet=>{window.phantom={solana:{connect:async()=>({publicKey:wallet}),signMessage:async bytes=>{window.signedText=new TextDecoder().decode(bytes);return {signature:new Uint8Array(64)};}}};},wallet);
  await page.goto('http://claim.test/');
  await expect(page.getByRole('heading',{name:'Review your launch policy'})).toBeVisible();
  await expect(page.locator('#network-label')).toHaveText('Devnet · test SOL');
  await expect(page.locator('#request-details')).toContainText('12 hours');
  await expect(page.locator('#message')).not.toBeVisible();
  for(const width of [320,390,589,1280]){
   await page.setViewportSize({width,height:844});
   await page.getByText('Review exact message',{exact:true}).click();
   await expect(page.locator('#message')).toHaveText(message);
   assert.equal(await page.evaluate(()=>document.documentElement.scrollWidth<=innerWidth),true);
   assert.ok(await page.locator('pre').evaluate(node=>node.clientHeight<=260));
   await page.getByText('Review exact message',{exact:true}).click();
  }
  await page.setViewportSize({width:390,height:844});
  await page.screenshot({path:'tmp/launch-policy-signer-mobile.png',fullPage:true});
  await page.locator('#sign').click();
  await expect(page.getByRole('status')).toContainText('Signature received');
  assert.equal(await page.evaluate(()=>window.signedText),message);
  assert.equal(Buffer.from(submitted.signature,'base64').length,64);
  assert.deepEqual(errors,[]);
 }finally{await browser.close();}
});
