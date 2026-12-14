import test from 'node:test';
import assert from 'node:assert/strict';
import {Keypair,PublicKey} from '@solana/web3.js';
import {NATIVE_MINT,MintLayout,TOKEN_PROGRAM_ID} from '@solana/spl-token';
import {createAppTradeReferralService} from '../server/app-trade-referral-service.mjs';
import {SOLANA_GENESIS} from '../solana-network.js';
import {APPROVED_PROTOCOL_FEE_SPLIT} from '../distribution-policy.js';
import {createAppTradeReferralRoutes} from '../server/routes/app-trade-referrals.mjs';
const key=n=>Keypair.fromSeed(new Uint8Array(32).fill(n)).publicKey.toBase58();
const split=APPROVED_PROTOCOL_FEE_SPLIT;
export function memory(state={}) {return {read:async()=>structuredClone(state),update:async fn=>fn(state),state};}
function setup(extra={}) {
 const store=memory({referrals:{attributions:{[key(1)]:{wallet:key(1),inviterWallet:key(2),lock:'first-touch',capturedAt:'2026-12-08T00:00:00Z'}}}});
 const options={store,connection:{getGenesisHash:async()=>SOLANA_GENESIS.devnet},cluster:'devnet',treasury:key(4),
  referralSigner:()=>Keypair.fromSeed(new Uint8Array(32).fill(3)),
  readPolicy:async()=>({split,revision:1,tradeBps:100}),now:()=>Date.parse('2026-12-08T01:00:00Z'),...extra};
 return {...options,service:createAppTradeReferralService(options)};
}
const input=()=>({trader:key(1),mint:key(8),side:'buy',quoteMint:String(NATIVE_MINT),quoteDecimals:9,quoteAmountRaw:'1000000000'});
test('quote freezes server-derived fee, first-touch upline and active revision',async()=>{
 const {service,store}=setup(),quote=await service.quote(input());
 assert.equal(quote.feeRaw,'10000000'); assert.equal(quote.referralRaw,'60000'); assert.equal(quote.treasuryRaw,'9940000');
 assert.deepEqual(quote.upline,[key(2)]); assert.equal(quote.policyRevision,1);
 assert.deepEqual(store.state.appTradeReferralQuotes[quote.id],quote);
 store.state.referrals.attributions[key(1)].inviterWallet=key(9);
 assert.deepEqual((await store.read()).appTradeReferralQuotes[quote.id].upline,[key(2)]);
 assert.equal(await service.reservedLamports(),0n);
});
test('quote rounds fee up exactly and rejects untrusted fee, network, and malformed side',async()=>{
 const {service}=setup();assert.equal((await service.quote({...input(),quoteAmountRaw:'101'})).feeRaw,'2');
 await assert.rejects(service.quote({...input(),feeRaw:'1'}),/fee/i);
 await assert.rejects(service.quote({...input(),side:'other'}),/side/i);
 await assert.rejects(setup({cluster:'mainnet-beta'}).service.quote(input()),/Devnet/i);
 await assert.rejects(setup({connection:{getGenesisHash:async()=>SOLANA_GENESIS['mainnet-beta']}}).service.quote(input()),/network/i);
});
test('cycles fail closed; future first-touch edges do not earn',async()=>{
 const {service,store}=setup();store.state.referrals.attributions[key(2)]={wallet:key(2),inviterWallet:key(1),lock:'first-touch',capturedAt:'2026-12-08T00:00:00Z'};
 await assert.rejects(service.quote(input()),/cycle/i);
 delete store.state.referrals.attributions[key(2)];store.state.referrals.attributions[key(1)].capturedAt='2026-12-09T00:00:00Z';
 assert.equal((await service.quote(input())).referralRaw,'0');
});
test('quote creation is capped per wallet and active unscanned quotes globally',async()=>{
 const {service,store}=setup();for(let count=0;count<6;count++)await service.quote(input());
 await assert.rejects(service.quote(input()),error=>error.status===429);
 assert.equal(Object.keys(store.state.appTradeReferralQuotes).length,6);
 const other=setup();other.store.state.appTradeReferralQuotes={};
 for(let count=0;count<500;count++)other.store.state.appTradeReferralQuotes[count]={id:String(count),trader:key(10),createdAt:'2026-12-07T00:00:00Z'};
 await assert.rejects(other.service.quote(input()),error=>error.status===429);
 other.store.state.appTradeReferralScans=Object.fromEntries(Object.keys(other.store.state.appTradeReferralQuotes).map(id=>[id,{status:'complete'}]));
 assert.ok((await other.service.quote(input())).id);
});
test('routes require same origin, bounded mutations, quote owner and claim owner sessions',async()=>{
 let called=0,result,session={wallet:key(1)},allowed=true;
 const handler=createAppTradeReferralRoutes({cluster:'devnet',env:{CORS_ORIGIN:'https://richpad.fun'},clientKey:()=> 'test',
  store:{chargeRpcRate:async()=>allowed},referralSession:async()=>session,body:async req=>req.input,
  respond:(res,status,data)=>{result={status,data};},service:{quote:async()=>{called++;return {id:'ok'};},claims:async()=>({claims:[]}),claim:async()=>{called++;return {status:'finalized'};}}});
 const res={setHeader(){}},req={method:'POST',headers:{origin:'https://evil.example'},input:input()};
 await handler(req,res,new URL('https://richpad.fun/api/trade-referrals/quote'));assert.equal(result.status,403);
 req.headers.origin='https://richpad.fun';session=null;
 await handler(req,res,new URL('https://richpad.fun/api/trade-referrals/quote'));assert.equal(result.status,401);
 session={wallet:key(2)};
 await handler(req,res,new URL('https://richpad.fun/api/trade-referrals/quote'));assert.equal(result.status,403);
 session={wallet:key(1)};allowed=false;
 await handler(req,res,new URL('https://richpad.fun/api/trade-referrals/quote'));assert.equal(result.status,429);
 allowed=true;await handler(req,res,new URL('https://richpad.fun/api/trade-referrals/quote'));assert.equal(result.status,200);assert.equal(called,1);
 req.method='GET';await handler(req,res,new URL(`https://richpad.fun/api/trade-referrals/claims?wallet=${key(2)}`));assert.equal(result.status,403);
 req.method='POST';req.input={wallet:key(2)};await handler(req,res,new URL('https://richpad.fun/api/trade-referrals/claims/q/1'));assert.equal(result.status,403);
 assert.equal(called,1);
});
test('paired quote decimals come from the actual mint; caller decimals cannot change amounts',async()=>{
 const context=setup(),data=Buffer.alloc(MintLayout.span);
 MintLayout.encode({mintAuthorityOption:0,mintAuthority:PublicKey.default,supply:1000000000n,decimals:6,isInitialized:true,
  freezeAuthorityOption:0,freezeAuthority:PublicKey.default},data);
 context.connection.getAccountInfo=async()=>({data,owner:TOKEN_PROGRAM_ID,executable:false,lamports:2000000});
 const quote=await context.service.quote({...input(),quoteMint:key(9),quoteDecimals:6});
 assert.equal(quote.quoteMint,key(9));assert.equal(quote.quoteDecimals,6);assert.equal(quote.feeRaw,'10000000');
 await assert.rejects(context.service.quote({...input(),quoteMint:key(9),quoteDecimals:9}),/decimals/i);
});
test('readiness requires the configured dedicated signable referral handle and published policy',async()=>{
 assert.equal((await setup().service.readiness()).ready,true);
 assert.equal((await setup({referralSigner:()=>({publicKey:new PublicKey(key(3))})}).service.readiness()).ready,false);
 assert.equal((await setup({referralSigner:()=>({publicKey:new PublicKey(key(3)),remoteRole:'treasury-trade',remoteSign:async()=>null})}).service.readiness()).ready,false);
 assert.equal((await setup({readPolicy:async()=>({split,revision:0,tradeBps:100})}).service.readiness()).ready,false);
 for(const revision of ['1',-1,1.5,Number.MAX_SAFE_INTEGER+1])assert.equal((await setup({readPolicy:async()=>({split,revision,tradeBps:100})}).service.readiness()).ready,false);
 assert.equal((await setup({readPolicy:async()=>({split,revision:1,tradeBps:501})}).service.readiness()).ready,false);
});
test('first-touch quote timing preserves milliseconds and excludes later edges within the same second',async()=>{
 const created=Date.parse('2026-12-08T01:00:00.900Z'),context=setup({now:()=>created});
 context.store.state.referrals.attributions[key(1)].capturedAt='2026-12-08T01:00:00.100Z';
 assert.deepEqual((await context.service.quote(input())).upline,[key(2)]);
 context.store.state.referrals.attributions[key(1)].capturedAt='2026-12-08T01:00:00.901Z';
 assert.deepEqual((await context.service.quote(input())).upline,[]);
});
