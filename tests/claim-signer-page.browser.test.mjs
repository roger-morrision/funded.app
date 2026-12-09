import test from 'node:test';
import assert from 'node:assert/strict';
import {chromium,expect} from '@playwright/test';
import {renderClaimSignerPage} from '../server/claim-signer-page.mjs';
import {renderTradeSignerPage} from '../server/trade-signer-page.mjs';
import {readFileSync,writeFileSync} from 'node:fs';
import {createRequire} from 'node:module';
import {Keypair,SystemProgram,Transaction} from '@solana/web3.js';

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

test('mobile claims show exact amounts and sign inside Phantom at phone and desktop widths',async()=>{
 const browser=await chromium.launch();
 try{
  const wallet=Keypair.generate(),authority=Keypair.generate();
  const transaction=new Transaction({feePayer:wallet.publicKey,recentBlockhash:Keypair.generate().publicKey.toBase58()})
   .add(SystemProgram.transfer({fromPubkey:authority.publicKey,toPubkey:wallet.publicKey,lamports:123456789}));
  const request={publicKey:String(wallet.publicKey),transaction:transaction.serialize({requireAllSignatures:false,verifySignatures:false}).toString('base64'),
   summary:{kind:'claim',mint:String(authority.publicKey),tokenSymbol:'tEsT7',recipient:String(wallet.publicKey),amountLamports:'123456789'}};
  const web3=readFileSync(createRequire(import.meta.url).resolve('@solana/web3.js/lib/index.iife.min.js'),'utf8');
  const page=await browser.newPage({viewport:{width:390,height:844}}),errors=[],computed=[];let submitted;
  const symbolStyle=node=>{const style=getComputedStyle(node),card=getComputedStyle(node.closest('.card'));return{text:node.textContent,color:style.color,fontSize:style.fontSize,fontWeight:style.fontWeight,overflowWrap:style.overflowWrap,cardBorderWidth:card.borderTopWidth,cardBorderColor:card.borderTopColor,cardBackground:card.backgroundColor,pageWidth:document.documentElement.scrollWidth,viewportWidth:innerWidth,fullMint:document.querySelector('#claim-mint').textContent};};
  page.on('pageerror',error=>errors.push(error.message));
  await page.route('http://claim.test/**',route=>{
   const path=new URL(route.request().url()).pathname;
   if(path.endsWith('/web3.js'))return route.fulfill({contentType:'application/javascript',body:web3});
   if(path.includes('trade-request')||path.includes('trade-refresh'))return route.fulfill({json:request});
   if(path.includes('trade-status'))return route.fulfill({json:{status:'signed'}});
   if(route.request().method()==='POST'){submitted=route.request().postDataJSON();return route.fulfill({json:{status:'complete'}});}
   return route.fulfill({contentType:'text/html',body:renderTradeSignerPage('a'.repeat(48)).html});
  });
  await page.addInitScript(secret=>{window.phantom={solana:{
   connect:async()=>({publicKey:window.solanaWeb3.Keypair.fromSecretKey(Uint8Array.from(secret)).publicKey}),
   signTransaction:async transaction=>{window.claimApprovedMessage=Array.from(transaction.serializeMessage());transaction.partialSign(window.solanaWeb3.Keypair.fromSecretKey(Uint8Array.from(secret)));return transaction;}
  }};},[...wallet.secretKey]);
  await page.goto('http://claim.test/');
  await expect(page.getByRole('heading',{name:'Review claim'})).toBeVisible();
  await expect(page.getByRole('button',{name:'Approve Claim in Phantom'})).toBeEnabled();
  await expect(page.locator('#claim-amount')).toHaveText('0.123456789 SOL');
  await expect(page.locator('#claim-recipient')).toHaveText(String(wallet.publicKey));
  await expect(page.locator('#claim-symbol')).toHaveText('tEsT7');
  await expect(page.locator('#claim-mint')).toHaveText(String(authority.publicKey));
  for(const width of [320,390,900,1280]){
   await page.setViewportSize({width,height:844});
   assert.equal(await page.evaluate(()=>document.documentElement.scrollWidth<=innerWidth),true);
   assert.equal(await page.locator('#heading').evaluate(node=>getComputedStyle(node).color),'rgb(245, 196, 81)');
   assert.equal(await page.locator('#claim-amount').evaluate(node=>getComputedStyle(node).color),'rgb(245, 196, 81)');
   assert.equal(await page.locator('#sign').evaluate(node=>getComputedStyle(node).backgroundColor),'rgb(244, 163, 64)');
   assert.ok((await page.locator('#sign').boundingBox()).height>=44);
   assert.equal(await page.locator('#claim-review').evaluate(node=>getComputedStyle(node).borderTopWidth),'1px');
   computed.push({variant:'known',width,...await page.locator('#claim-symbol').evaluate(symbolStyle)});
  }
  for(const value of ['W'.repeat(16),'Q&"TEST',undefined,'<img src=x>','W'.repeat(17),'bad\nlabel']){
   request.summary.tokenSymbol=value;await page.reload();const expected=typeof value==='string'&&value.length<=16&&!/[\x00-\x1f<>]/.test(value)?value:'Symbol unavailable';
   await expect(page.locator('#claim-symbol')).toHaveText(expected);
   assert.equal(await page.locator('#claim-symbol img,#claim-symbol script,#claim-symbol svg').count(),0);
   for(const width of [320,390,900,1280]){await page.setViewportSize({width,height:844});assert.equal(await page.evaluate(()=>document.documentElement.scrollWidth<=innerWidth),true);await expect(page.locator('#claim-mint')).toHaveText(String(authority.publicKey));const color=await page.locator('#claim-symbol').evaluate(node=>getComputedStyle(node).color);assert.equal(color,expected==='Symbol unavailable'?'rgb(168, 159, 186)':'rgb(245, 196, 81)');computed.push({variant:expected==='Symbol unavailable'?'unavailable':'bounded-known',width,...await page.locator('#claim-symbol').evaluate(symbolStyle)});}
  }
  writeFileSync('tmp/claim-symbol-review-computed.json',JSON.stringify({scope:'mocked-phone-claim-review-symbol',financialActions:0,viewports:[320,390,900,1280],cases:computed},null,2)+'\n');
  request.summary.tokenSymbol='tEsT7';
  request.summary.amountLamports='1';await page.reload();
  await expect(page.locator('#claim-amount')).toHaveText('0.000000001 SOL');
  delete request.summary.amountLamports;await page.reload();
  await expect(page.locator('#claim-amount-row')).toBeHidden();
  delete request.summary.recipient;await page.reload();
  await expect(page.locator('#claim-recipient')).toHaveText('Review destination in Phantom');
  request.summary.recipient=String(wallet.publicKey);
  request.summary.amountLamports='123456789';await page.reload();
  await page.setViewportSize({width:390,height:844});
  await page.screenshot({path:'tmp/creator-claim-review-mobile.png',fullPage:true});
  await page.locator('#sign').click();
  await expect(page.getByRole('heading',{name:'Claim approved'})).toBeVisible();
  await expect(page.locator('#outcome-detail')).toContainText('payout verification');
  const signed=Transaction.from(Buffer.from(submitted.transaction,'base64'));
  assert.equal(signed.verifySignatures(false),true);
  assert.deepEqual(Buffer.from(await page.evaluate(()=>window.claimApprovedMessage)),transaction.serializeMessage());
  assert.equal(signed.signatures.find(row=>row.publicKey.equals(authority.publicKey)).signature,null);
  assert.deepEqual(errors,[]);
 }finally{await browser.close();}
});
