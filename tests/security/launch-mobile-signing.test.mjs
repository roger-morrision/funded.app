import test from 'node:test';
import assert from 'node:assert/strict';
import bs58 from 'bs58';
import nacl from 'tweetnacl';
import {Keypair,SystemProgram,Transaction,TransactionMessage,VersionedTransaction,ComputeBudgetProgram} from '@solana/web3.js';
import {verifyPhantomMobileTransaction} from '../../phantom-mobile-crypto.js';
import {createMobileWalletRelay} from '../../server/mobile-wallet-relay.mjs';
import {createMobileWalletController} from '../../src/features/wallet/mobile-controller.js';
import {launchPolicyStatement} from '../../launch-policy-auth.js';
import {APPROVED_PROTOCOL_FEE_SPLIT} from '../../distribution-policy.js';
import {MARKETING_AGENCY_POLICY,newLaunchAgencySelection} from '../../config/marketing-agency.js';
const origin='https://funded.vip',id='a'.repeat(48),pollToken='b'.repeat(64);
const payer=Keypair.fromSeed(new Uint8Array(32).fill(71)),mint=Keypair.fromSeed(new Uint8Array(32).fill(72));
const hash=Keypair.fromSeed(new Uint8Array(32).fill(73)).publicKey.toBase58(),fresh=Keypair.fromSeed(new Uint8Array(32).fill(74)).publicKey.toBase58();
const context={localSignerPublicKeys:[String(mint.publicKey)]};
const summary={kind:'launch',mint:String(mint.publicKey),vault:String(mint.publicKey),tokenName:'QA',tokenSymbol:'QA',reserveTokens:'1',expectedSol:'0',maximumSol:'0'};
function fixture(v0){
 const ix=SystemProgram.createAccount({fromPubkey:payer.publicKey,newAccountPubkey:mint.publicKey,lamports:1,space:0,programId:SystemProgram.programId});
 return v0?new VersionedTransaction(new TransactionMessage({payerKey:payer.publicKey,recentBlockhash:hash,instructions:[ix]}).compileToV0Message()):new Transaction({feePayer:payer.publicKey,recentBlockhash:hash}).add(ix);
}
const wire=t=>t.serialize({requireAllSignatures:false,verifySignatures:false});
const clone=t=>{let parsed=VersionedTransaction.deserialize(wire(t));return parsed.version==='legacy'?Transaction.from(wire(t)):parsed;};
const sign=(t,keys)=>t instanceof VersionedTransaction?t.sign(keys):t.partialSign(...keys);
function relayFixture(){let refreshes=0;const relay=createMobileWalletRelay({appOrigin:origin,getLatestBlockhash:async()=>{refreshes++;return{blockhash:fresh,lastValidBlockHeight:999};}});
 return{refreshes:()=>refreshes,async call(path,body,method='POST'){
  let status,data;await relay.handle({method,headers:{origin,'x-mobile-wallet-token':pollToken}},
   {writeHead(s){status=s;},end(v){try{data=JSON.parse(String(v));}catch{data=String(v);}}},new URL(path,origin),async()=>body);
  return{status,data};
 }};
}
async function register(r,t,extra={}){return r.call('/api/mobile-wallet/relay',{id,pollToken,transactionRequest:{publicKey:String(payer.publicKey),transaction:Buffer.from(wire(t)).toString('base64'),lastValidBlockHeight:100,summary,launchSigning:context,...extra}});}
for(const v0 of [false,true]){
 test(`${v0?'v0':'legacy'} launch wallet-first accepts declared missing mint signature and preserves hash/expiry`,async()=>{
  const original=fixture(v0),signed=clone(original);sign(signed,[payer]);
  assert(verifyPhantomMobileTransaction(original,bs58.encode(wire(signed)),String(payer.publicKey),hash,context));
  const r=relayFixture();assert.equal((await register(r,original)).status,201);
  const refreshed=await r.call(`/api/mobile-wallet/trade-refresh/${id}`,{});assert.equal(refreshed.status,200);
  assert.equal(refreshed.data.transaction,Buffer.from(wire(original)).toString('base64'));assert.equal(r.refreshes(),0);
  assert.equal((await r.call(`/api/mobile-wallet/trade/${id}`,{transaction:Buffer.from(wire(signed)).toString('base64')})).status,200);
  const result=await r.call(`/api/mobile-wallet/relay/${id}`,null,'GET');
  assert.equal(result.data.result.blockhash,hash);assert.equal(result.data.result.lastValidBlockHeight,100);
 });
 test(`${v0?'v0':'legacy'} generic or undeclared missing signatures remain rejected`,()=>{
  const original=fixture(v0),signed=clone(original);sign(signed,[payer]);
  assert.throws(()=>verifyPhantomMobileTransaction(original,bs58.encode(wire(signed)),String(payer.publicKey),hash));
  assert.throws(()=>verifyPhantomMobileTransaction(original,bs58.encode(wire(signed)),String(payer.publicKey),hash,{localSignerPublicKeys:[]}));
 });
 test(`${v0?'v0':'legacy'} relay rejects malformed launch context and missing expiry`,async()=>{
  for(const extra of [{launchSigning:{localSignerPublicKeys:[String(payer.publicKey)]}},
   {launchSigning:{localSignerPublicKeys:[String(mint.publicKey),String(mint.publicKey)]}},
   {launchSigning:{localSignerPublicKeys:[]}}, {lastValidBlockHeight:undefined},{summary:undefined}]){
   const r=relayFixture();assert.equal((await register(r,fixture(v0),extra)).status,400);
  }
 });
 test(`${v0?'v0':'legacy'} relay rejects missing payer, bad local signatures, and changed business bytes`,async()=>{
  for(const change of ['missing-payer','invalid-local','changed-message','dropped-local']){
   const original=fixture(v0);if(change==='dropped-local')sign(original,[mint]);
   const signed=clone(original);
   if(change==='changed-message'){if(v0)signed.message.recentBlockhash=fresh;else signed.recentBlockhash=fresh;}
   if(change==='dropped-local'){if(v0)signed.signatures[1]=new Uint8Array(64);else signed.signatures.find(s=>s.publicKey.equals(mint.publicKey)).signature=null;}
   if(change!=='missing-payer')sign(signed,[payer]);
   if(change==='invalid-local'){if(v0)signed.signatures[1]=new Uint8Array(64).fill(1);else signed.addSignature(mint.publicKey,Buffer.alloc(64,1));}
   assert.throws(()=>verifyPhantomMobileTransaction(original,bs58.encode(wire(signed)),String(payer.publicKey),change==='changed-message'?fresh:hash,context),change);
   const r=relayFixture();assert.equal((await register(r,original)).status,201);
   assert.equal((await r.call(`/api/mobile-wallet/trade/${id}`,{transaction:Buffer.from(wire(signed)).toString('base64')})).status,400,change);
   assert.deepEqual((await r.call(`/api/mobile-wallet/relay/${id}`,null,'GET')).data,{status:'pending'},change);
   const retained=await r.call(`/api/mobile-wallet/trade-request/${id}`,null,'GET');
   assert.equal(retained.status,200,change);
   assert.equal(retained.data.transaction,Buffer.from(wire(original)).toString('base64'),change);
   assert.equal(VersionedTransaction.deserialize(Buffer.from(retained.data.transaction,'base64')).message.recentBlockhash,hash,change);
   assert.equal(retained.data.lastValidBlockHeight,100,change);
   assert.equal(r.refreshes(),0,change);
  }
 });
 test(`${v0?'v0':'legacy'} existing valid mint signatures are retained and original expiry survives without refresh`,async()=>{
  const original=fixture(v0);sign(original,[mint]);const signed=clone(original);sign(signed,[payer]);
  assert(verifyPhantomMobileTransaction(original,bs58.encode(wire(signed)),String(payer.publicKey),hash,context));
  const r=relayFixture();assert.equal((await register(r,original)).status,201);
  assert.equal((await r.call(`/api/mobile-wallet/trade/${id}`,{transaction:Buffer.from(wire(signed)).toString('base64')})).status,200);
  assert.equal((await r.call(`/api/mobile-wallet/relay/${id}`,null,'GET')).data.result.lastValidBlockHeight,100);
 });
}
test('launch verification accepts bounded compute-budget additions under the existing network fee cap',()=>{
 const original=new Transaction({feePayer:payer.publicKey,recentBlockhash:hash}).add(SystemProgram.transfer({fromPubkey:payer.publicKey,toPubkey:mint.publicKey,lamports:1}));
 const signed=clone(original);signed.instructions.unshift(ComputeBudgetProgram.setComputeUnitLimit({units:200000}));sign(signed,[payer]);
 assert(verifyPhantomMobileTransaction(original,bs58.encode(wire(signed)),String(payer.publicKey),hash));
 assert(verifyPhantomMobileTransaction(original,bs58.encode(wire(signed)),String(payer.publicKey),hash,{localSignerPublicKeys:[]}));
});
for(const v0 of [false,true])test(`${v0?'v0':'legacy'} launch wallet-first allows bounded compute prefix but rejects excessive fees and business changes`,async()=>{
 const original=fixture(v0);
 const amended=(price,changeBusiness=false)=>{
  const body=TransactionMessage.decompile(VersionedTransaction.deserialize(wire(original)).message).instructions;
  if(changeBusiness)body.push(SystemProgram.transfer({fromPubkey:payer.publicKey,toPubkey:mint.publicKey,lamports:1}));
  const instructions=[ComputeBudgetProgram.setComputeUnitLimit({units:200000}),ComputeBudgetProgram.setComputeUnitPrice({microLamports:price}),...body];
  const tx=v0?new VersionedTransaction(new TransactionMessage({payerKey:payer.publicKey,recentBlockhash:hash,instructions}).compileToV0Message()):new Transaction({feePayer:payer.publicKey,recentBlockhash:hash}).add(...instructions);
  sign(tx,[payer]);return tx;
 };
 assert(verifyPhantomMobileTransaction(original,bs58.encode(wire(amended(1000))),String(payer.publicKey),hash,context));
 assert.throws(()=>verifyPhantomMobileTransaction(original,bs58.encode(wire(amended(100000000))),String(payer.publicKey),hash,context));
 assert.throws(()=>verifyPhantomMobileTransaction(original,bs58.encode(wire(amended(1000,true))),String(payer.publicKey),hash,context));
 for(const [price,changed,status] of [[1000,false,200],[100000000,false,400],[1000,true,400]]){
  const r=relayFixture();assert.equal((await register(r,original)).status,201);
  assert.equal((await r.call(`/api/mobile-wallet/trade/${id}`,{transaction:Buffer.from(wire(amended(price,changed))).toString('base64')})).status,status);
 }
});
test('generic unsigned legacy trades retain their existing refresh behavior',async()=>{
 const original=new Transaction({feePayer:payer.publicKey,recentBlockhash:hash}).add(SystemProgram.transfer({fromPubkey:payer.publicKey,toPubkey:mint.publicKey,lamports:1}));
 const r=relayFixture();assert.equal((await register(r,original,{launchSigning:undefined,summary:undefined})).status,201);
 const refreshed=await r.call(`/api/mobile-wallet/trade-refresh/${id}`,{});assert.equal(refreshed.status,200);assert.equal(r.refreshes(),1);
 assert.equal(Transaction.from(Buffer.from(refreshed.data.transaction,'base64')).recentBlockhash,fresh);
});

test('only claims allow the payout authority to sign later, with the exact reviewed message and wallet signature',async()=>{
 for(const variant of ['claim','trade','changed','unsigned','authority-signed']){
  const original=new Transaction({feePayer:payer.publicKey,recentBlockhash:hash}).add(SystemProgram.transfer({fromPubkey:mint.publicKey,toPubkey:payer.publicKey,lamports:123}));
  const r=relayFixture();
  assert.equal((await register(r,original,{launchSigning:undefined,summary:variant==='trade'?undefined:{kind:'claim',amountLamports:'123'}})).status,201);
  await r.call(`/api/mobile-wallet/trade-refresh/${id}`,{});
  const signed=clone(original);signed.recentBlockhash=fresh;
  if(variant==='changed')signed.instructions[0]=SystemProgram.transfer({fromPubkey:mint.publicKey,toPubkey:payer.publicKey,lamports:999});
  if(variant!=='unsigned')signed.partialSign(payer);
  if(variant==='authority-signed')signed.partialSign(mint);
  const result=await r.call(`/api/mobile-wallet/trade/${id}`,{transaction:Buffer.from(wire(signed)).toString('base64')});
  assert.equal(result.status,variant==='claim'?200:400,variant+': '+JSON.stringify(result.data));
 }
});

test('relay rejects malformed claim review metadata',async()=>{
 for(const bad of [{amountLamports:'-1'},{amountLamports:'1e9'},{amountLamports:123},{mint:'invalid'},{recipient:'invalid'}]){
  const r=relayFixture();assert.equal((await register(r,fixture(false),{launchSigning:undefined,summary:{kind:'claim',...bad}})).status,400);
 }
});
for(const v0 of [false,true])test(`${v0?'v0':'legacy'} mobile controller forwards launch context and rejects changed expiry`,async()=>{
 for(const expiry of [100,101]){
  const session={publicKey:String(payer.publicKey),session:bs58.encode(nacl.sign(Buffer.from(JSON.stringify({app_url:origin,chain:'solana',cluster:'devnet'})),payer.secretKey)),
   secretKey:bs58.encode(new Uint8Array(32).fill(1)),phantomPublicKey:bs58.encode(new Uint8Array(32).fill(2))};
  let provider,request;
  const field={},dialog={open:false,querySelector:()=>field,querySelectorAll:()=>[],showModal(){this.open=true;}};
  const controller=createMobileWalletController({
   apiRequest:async(path,options)=>{
    if(path==='/api/mobile-wallet/relay'){request=options.body.transactionRequest;return{available:true,data:{callbackUrl:origin+'/api/mobile-wallet/callback/'+options.body.id}};}
    const unsigned=VersionedTransaction.deserialize(Buffer.from(request.transaction,'base64'));unsigned.sign([payer]);
    return{available:true,data:{status:'complete',result:{transaction:bs58.encode(unsigned.serialize()),blockhash:hash,lastValidBlockHeight:expiry}}};
   },getSolana:async()=>({PublicKey:payer.publicKey.constructor}),getWallet:()=>null,activateWallet:p=>{provider=p;},
   wasWalletManuallyDisconnected:()=>false,closeDialog:()=>{dialog.open=false;},
   window:{location:{origin}},document:{querySelector:s=>s==='#mobile-wallet-dialog'?dialog:field},
   sessionStorage:{getItem:()=>JSON.stringify(session),removeItem(){}},
  });
  assert.equal(await controller.restore(),true);
  const transaction=fixture(v0);transaction.fundedLastValidBlockHeight=100;transaction.fundedLaunchSigning=context;transaction.fundedLaunchSummary=summary;
  if(expiry===101)await assert.rejects(provider.signTransaction(transaction),/expiry/);
  else{
   const returned=await provider.signTransaction(transaction);assert.notEqual(returned,transaction);
   assert.equal(returned.fundedLastValidBlockHeight,100);
   assert(verifyPhantomMobileTransaction(transaction,bs58.encode(wire(returned)),String(payer.publicKey),hash,context));
  }
  assert.deepEqual(request.launchSigning,context);assert.deepEqual(request.summary,summary);
  assert.equal(request.lastValidBlockHeight,100);
 }
});
test('relay validates optional launch stage labels and amount metadata',async()=>{
 const invalid=[{stepKind:'withdraw'}, {stepKind:'promotion-burn',burnTokenAmount:'1e9'},
  {burnTokenAmount:'-1'}, {burnMint:'not-a-mint'}, {paymentAmount:'1.5'},
  {maximumPaymentAmount:'-1'}, {paymentDecimals:13}, {paymentDecimals:1.5},
  {paymentUnit:'<script>'}, {developerBaseUnits:'-1'}, {tokenDecimals:10},
  {stepKind:'promotion-burn'}, {stepKind:'developer-buy'},
  {paymentAmount:'2',maximumPaymentAmount:'1'}];
 for(const extra of invalid){const r=relayFixture();assert.equal((await register(r,fixture(false),{summary:{...summary,...extra}})).status,400,JSON.stringify(extra));}
 for(const stepKind of ['initialize-mint-router','launch','promotion-burn','developer-buy']){
  const extra=stepKind==='promotion-burn'?{burnTokenAmount:'25000.5',burnMint:String(mint.publicKey)}
   :stepKind==='developer-buy'?{paymentAmount:'100',maximumPaymentAmount:'110',paymentDecimals:6,paymentUnit:'USDC',developerBaseUnits:'123',tokenDecimals:6}:{};
  const r=relayFixture();assert.equal((await register(r,fixture(false),{summary:{...summary,stepKind,...extra}})).status,201);
 }
 for(const tokenDecimals of [0,7,9]){
  const r=relayFixture();assert.equal((await register(r,fixture(false),{summary:{...summary,tokenDecimals}})).status,201);
 }
});

test('mobile relay accepts the current launch policy and verifies its exact full message',async()=>{
 const key=String(payer.publicKey),message=launchPolicyStatement({mint:key,creatorWallet:key,cluster:'devnet',signature:'1'.repeat(88),
  communityAllocation:3,developerLockSeconds:300,xUserId:'2076871542202638336',
  feeDistribution:{creatorDirected:{shares:{creatorWalletPercent:50,holderAirdropPercent:20,solClaimPercent:10},recipients:{xAccount:'@JohnTrand83'}}},
  pumpFeeRoute:{scope:'per-mint-v3',router:key,programId:key,initialAuthority:key,protocolSplit:APPROVED_PROTOCOL_FEE_SPLIT},
  marketingAgency:{version:MARKETING_AGENCY_POLICY.version,configRevision:'1',selectedAgents:newLaunchAgencySelection()},
  launchServiceFee:{quoteId:'q'.repeat(64),policyHash:'f'.repeat(64),amountLamports:'20000000',recipient:key}});
 assert(message.length>1024);const r=relayFixture();
 assert.equal((await r.call('/api/mobile-wallet/relay',{id,pollToken,signRequest:{message,publicKey:key}})).status,201);
 assert.equal((await r.call('/api/mobile-wallet/sign-request/'+id,null,'GET')).data.message,message);
 const signature=Buffer.from(nacl.sign.detached(new TextEncoder().encode(message),payer.secretKey)).toString('base64');
 assert.equal((await r.call('/api/mobile-wallet/sign/'+id,{signature})).status,200);
});

test('mobile relay keeps a bounded message limit',async()=>{
 const r=relayFixture();
 assert.equal((await r.call('/api/mobile-wallet/relay',{id,pollToken,signRequest:{message:'x'.repeat(8193),publicKey:String(payer.publicKey)}})).status,400);
});
