import test from 'node:test';
import assert from 'node:assert/strict';
import {finishLaunchRegistration} from '../../src/features/launch/registration.js';
import {createLaunchReviewController} from '../../src/app/controllers/launch-review.js';

test('atomic registration sends the saved transaction authorization without a wallet message',async()=>{
 let messages=0,posts=0;
 const policy={mint:'mint',signature:'signature',policyAuthorization:{kind:'atomic-launch-v1',version:1,intentHash:'a'.repeat(64),metadataStatementHash:'b'.repeat(64)}};
 Object.assign(policy,{creatorWallet:'creator',cluster:'devnet',pumpFeeRoute:{transaction:policy.signature}});
 const app={assertWalletSessionCurrent(){},setLaunchStatus(){},recordLaunchEvent(){},apiRequest:async(_,request)=>{posts++;assert.equal(request.body,policy);return{available:true,data:{...policy,onchainVerified:true}};}};
 await finishLaunchRegistration(app,{policy,session:{address:'creator',provider:{signMessage(){messages++;throw Error('unexpected approval');}}},storage:{getItem:()=>JSON.stringify(policy),removeItem(){}}});
 assert.equal(messages,0);assert.equal(posts,1);
});

test('mint metadata authorization uses local signer and never asks the wallet',async()=>{
 let messages=0,local=0;
 const session={address:'creator',provider:{signMessage(){messages++;throw Error('wallet message requested');}}};
 const app={captureWalletSession:()=>session,getLaunchBurnPolicy:()=>({tier:'standard'}),assertWalletSessionCurrent(){},getLaunchMetadataPreview:()=>({}),assertImageReady(){},getPreparedImage:()=>null,canonicalLaunchSocialUrl:()=>'',metadataStatement:()=> 'metadata statement',Buffer,bs58:{encode:()=> 'legacy'},apiRequest:async(_,request)=>{assert.deepEqual(request.body.authorization,{kind:'mint-launch-v1',signature:Buffer.alloc(64,2).toString('base64')});throw Error('local signature reached service');}};
 await assert.rejects(createLaunchReviewController(app).prepareLaunchMetadata({mint:'mint',name:'name',symbol:'symbol',signMetadata:async bytes=>{local++;assert.equal(new TextDecoder().decode(bytes),'metadata statement');return new Uint8Array(64).fill(2);}},session),/local signature reached service/);
 assert.equal(messages,0);assert.equal(local,1);
});

test('incomplete or unsupported saved atomic authorization stops before any wallet request',async()=>{
 for(const authorization of [{kind:'atomic-launch-v1',version:1,intentHash:'a'.repeat(64)},{kind:'atomic-launch-v2',version:2}]){
  let messages=0,posts=0;
  const app={assertWalletSessionCurrent(){},setLaunchStatus(){},launchPolicyStatement:async()=> 'legacy',bs58:{encode:()=> 'signed'},apiRequest:async()=>{posts++;throw Error('unexpected registration');}};
  await assert.rejects(finishLaunchRegistration(app,{policy:{mint:'mint',signature:'signature',policyAuthorization:authorization},session:{provider:{signMessage:async()=>{messages++;return new Uint8Array(64);}}},storage:{setItem(){}}}),/authorization/i);
  assert.equal(messages,0);assert.equal(posts,0);
 }
});


test('normal launch completion registers its exact atomic receipt without Portfolio recovery',async()=>{
 const {readFile}=await import('node:fs/promises');
 const {runInNewContext}=await import('node:vm');
 const source=await readFile(new URL('../../src/app/controllers/launch-submit.js',import.meta.url),'utf8');
 const expression=source.match(/const launchPolicy = (\{[\s\S]*?\n      \});/)[1];
 const authorization={kind:'atomic-launch-v1',version:1,intentHash:'a'.repeat(64),metadataStatementHash:'b'.repeat(64)};
 const context={result:{mint:{publicKey:{toBase58:()=> 'mint'}},signature:'confirmed-original-receipt',policyAuthorization:authorization,reserveReceipt:{vault:'vault'},feeRoute:{}},
   session:{address:'creator'},creatorBuySol:0,developerLockSeconds:300,metadataPreview:{},supply:1e9,decimals:6,communityAllocation:3,
   fundedMint:null,launchBurn:{tier:'standard'},routeAddress:'router',routeState:{},v3FeeRouter:{split:{},programId:'program',initialAuthority:'authority'},
   feeDistributionInput:{},xLinked:false,xUserId:null,xRecipient:'',appState:new Proxy({APP_ECONOMICS:{},launchServiceQuote:{}},{get:(target,key)=>key in target?target[key]:()=>({})})};
 const policy=await runInNewContext('(async()=>('+expression+'))()',context);
 let messages=0,posts=0;
 const app={assertWalletSessionCurrent(){},setLaunchStatus(){},recordLaunchEvent(){},apiRequest:async(_,request)=>{
   posts++;assert.equal(request.body.signature,'confirmed-original-receipt');
   assert.equal(request.body.pumpFeeRoute.transaction,'confirmed-original-receipt');
   return{available:true,data:{...policy,onchainVerified:true}};
 }};
 await finishLaunchRegistration(app,{policy,session:{address:'creator',provider:{signMessage(){messages++;throw Error('unexpected approval');}}},storage:{getItem:()=>JSON.stringify(policy),removeItem(){}}});
 assert.equal(posts,1);assert.equal(messages,0);
});
