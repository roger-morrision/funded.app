import test from 'node:test';
import assert from 'node:assert/strict';
import {Keypair,PublicKey} from '@solana/web3.js';
import {TOKEN_PROGRAM_ID,TOKEN_2022_PROGRAM_ID,getAssociatedTokenAddressSync,NATIVE_MINT} from '@solana/spl-token';
import {createFundedBuyQuotes} from '../src/features/funded/buy-quotes.js';
import {createFundedTradingController} from '../src/app/controllers/funded-trading.js';
import {readTradeRecovery} from '../src/features/experience/trade-recovery-store.js';
import {DEFAULT_SERVICE_FEES} from '../service-fees.js';
const keys=Array.from({length:5},()=>Keypair.generate().publicKey),policy={version:'app-trade-referrals-v1',denominator:'10000000',levelUnits:['60000','25000','15000']};
function setup(){
 const input={value:'1',getClientRects:()=>[{}]},data=new Map();
 globalThis.document={hidden:false,querySelector:selector=>selector==='#funded-buy-amount'?input:null};
 globalThis.localStorage={getItem:key=>data.get(key)||null,setItem:(key,value)=>data.set(key,value)};
 const session={address:keys[0].toBase58(),provider:{publicKey:keys[0]}};
 const config={cluster:'devnet',hash:'a'.repeat(64),revision:2,recipient:keys[2].toBase58(),tradeRecipient:keys[2].toBase58(),policy:DEFAULT_SERVICE_FEES,
   tradeReferrals:{enabled:true,referralVault:keys[3].toBase58(),policy,policyRevision:2}};
 const app={APP_CLUSTER:'devnet',wallet:session.provider,connectedWalletAddress:session.address,PROTOCOL_FUNDED_MINT:keys[1].toBase58(),
   fundedBuyRoute:{status:'ready'},fundedBuyBusy:false,pendingTradeVerifications:new Map(),captureWalletSession:()=>session,canSignTransactions:()=>true,
   assertWalletSessionCurrent:()=>{},walletSignIn:{ensure:async()=>true},renderFundedBuyControl:()=>{},getTradePreviewConnection:async()=>({}),
   describeTradeQuote:()=>({}),apiRequest:async path=>{if(path==='/api/service-fees')return {available:true,data:config};throw Error('unexpected request');}};
 return {app,input,session,config};
}
test('the connected funded quote obtains a frozen referral quote through the actual quote owner',async()=>{
 const {app}=setup();let built=false;
 app.apiRequest=async(path,{body}={})=>path==='/api/service-fees'?{available:true,data:{cluster:'devnet',hash:'a'.repeat(64),revision:2,recipient:keys[2].toBase58(),tradeRecipient:keys[2].toBase58(),policy:DEFAULT_SERVICE_FEES,tradeReferrals:{enabled:true,referralVault:keys[3].toBase58(),policy,policyRevision:2}}}
   :{available:true,data:{...body,id:'funded-quote',cluster:'devnet',tradeBps:100,treasury:keys[2].toBase58(),referralVault:keys[3].toBase58(),treasuryRaw:body.feeRaw,referralRaw:'0',upline:[],levels:[],policy,policyRevision:2,createdAt:new Date().toISOString(),expiresAt:new Date(Date.now()+60000).toISOString()}};
 const quotes=createFundedBuyQuotes(app,{buildTrade:async args=>{
   assert.equal(typeof args.tradeReferralQuoteProvider,'function');built=true;
   const quote=await args.tradeReferralQuoteProvider({trader:args.user.toBase58(),mint:args.mint,side:'buy',quoteMint:NATIVE_MINT.toBase58(),quoteDecimals:9,quoteAmountRaw:'1000000000',feeRaw:'10000000'});
   return {instructions:[{}],feePolicy:{tradeReferralQuote:quote}};
 }});
 await quotes.refresh();assert.equal(built,true);assert.equal(app.fundedBuyPreview.trade.feePolicy.tradeReferralQuote.id,'funded-quote');
});
test('funded completion retains the signed quote identity when finalized receipt recording fails',async()=>{
 const {app,session}=setup(),signature='3'.repeat(88),messages=[];
 const trade={instructions:[{}],feePolicy:{feeOwner:keys[2].toBase58(),feeBps:100,tradeReferralQuote:{id:'saved-funded-quote'}},feeLamports:10000000,tokenDecimals:6,outputAmount:100};
 app.fundedBuyPreview={trade,amount:1,wallet:session.address,provider:session.provider,preparedAt:Date.now()};
 const rpc={getAccountInfo:async key=>key.equals(keys[1])?{owner:TOKEN_PROGRAM_ID}:null,getTokenAccountBalance:async()=>({value:{amount:'100'}})};
 Object.assign(app,{getTradePreviewConnection:async()=>rpc,getSolana:async()=>({PublicKey,TOKEN_PROGRAM_ID,TOKEN_2022_PROGRAM_ID,getAssociatedTokenAddressSync}),
   waitForSignatureConfirmation:async()=>({value:{err:null}}),renderFundedBuyControl:text=>messages.push(text),showToast:()=>{},loadFundedBurnState:async()=>{},
   submitTrade:async options=>{assert.equal(typeof options.onPrepared,'function');await options.onPrepared({signature,lastValidBlockHeight:55});
     assert.equal(readTradeRecovery().find(row=>row.signature===signature).tradeReferralQuoteId,'saved-funded-quote');return {...trade,signature,lastValidBlockHeight:55};},
   apiRequest:async(path,options)=>{assert.equal(path,'/api/trade-referrals/record');assert.deepEqual(options.body,{quoteId:'saved-funded-quote',signature});return {available:false};}});
 await createFundedTradingController(app).handleFundedBuy();
 const saved=readTradeRecovery().find(row=>row.signature===signature);assert.equal(saved.state,'pending');assert.equal(saved.tradeReferralQuoteId,'saved-funded-quote');
 assert.equal(app.pendingTradeVerifications.get(signature).tradeReferralQuoteId,'saved-funded-quote');
 assert.ok(messages.some(text=>String(text).includes(signature)));
});
test('the funded mobile buyer stops before transport when its recovery record cannot be saved',async()=>{
 const {app,session}=setup(),signature='6'.repeat(88),messages=[];let sent=0;
 session.provider.remoteMobile=true;
 const trade={instructions:[{}],feePolicy:{feeOwner:keys[2].toBase58(),feeBps:100,tradeReferralQuote:{id:'mobile-funded-quote'}},feeLamports:10000000};
 app.fundedBuyPreview={trade,amount:1,wallet:session.address,provider:session.provider,preparedAt:Date.now()};
 globalThis.localStorage.setItem=()=>{throw Error('Storage unavailable');};
 Object.assign(app,{getTradePreviewConnection:async()=>({getAccountInfo:async key=>key.equals(keys[1])?{owner:TOKEN_PROGRAM_ID}:null}),
   getSolana:async()=>({PublicKey,TOKEN_PROGRAM_ID,TOKEN_2022_PROGRAM_ID,getAssociatedTokenAddressSync}),
   renderFundedBuyControl:text=>messages.push(text),submitTrade:async options=>{await options.onPrepared({signature,lastValidBlockHeight:55});sent++;}});
 await createFundedTradingController(app).handleFundedBuy();
 assert.equal(sent,0);assert.equal(app.pendingTradeVerifications.has(signature),false);
 assert.equal(readTradeRecovery().find(row=>row.signature===signature).broadcastUncertain,false);
 assert(messages.some(message=>String(message).includes('Nothing was submitted')));
 assert(!messages.some(message=>String(message).includes('Confirmation is uncertain')));
});
test('the funded buyer retains the returned original receipt when the active wallet changes after send',async()=>{
 const {app,session}=setup(),signature='7'.repeat(88),messages=[];let current=true;
 const trade={instructions:[{}],feePolicy:{feeOwner:keys[2].toBase58(),feeBps:100,tradeReferralQuote:{id:'original-owner-quote'}},feeLamports:10000000};
 app.fundedBuyPreview={trade,amount:1,wallet:session.address,provider:session.provider,preparedAt:Date.now()};
 Object.assign(app,{getTradePreviewConnection:async()=>({getAccountInfo:async key=>key.equals(keys[1])?{owner:TOKEN_PROGRAM_ID}:null}),
   getSolana:async()=>({PublicKey,TOKEN_PROGRAM_ID,TOKEN_2022_PROGRAM_ID,getAssociatedTokenAddressSync}),
   assertWalletSessionCurrent:()=>{if(!current)throw Error('Wallet changed');},renderFundedBuyControl:text=>messages.push(text),
   submitTrade:async options=>{current=false;await options.onPrepared({signature,lastValidBlockHeight:55});throw Error('Wallet changed');}});
 await createFundedTradingController(app).handleFundedBuy();
 const saved=readTradeRecovery().find(row=>row.signature===signature);
 assert(saved,'the already submitted original must be retained before refusing the switched wallet');
 assert.equal(saved.walletAddress,session.address);assert.equal(saved.persisted,true);assert.equal(saved.tradeReferralQuoteId,'original-owner-quote');
 assert.equal(app.pendingTradeVerifications.get(signature).walletAddress,session.address);
 assert(messages.some(message=>String(message).includes(signature)));
});
test('the funded dialog refuses a fee-only preview after referrals are enabled',async()=>{
 const {app,session,config}=setup();let signed=false;
 app.serviceFeeConfig=config;
 app.fundedBuyPreview={trade:{instructions:[{}],feePolicy:{feeOwner:keys[2].toBase58(),feeBps:100}},amount:1,wallet:session.address,provider:session.provider,preparedAt:Date.now()};
 Object.assign(app,{getTradePreviewConnection:async()=>({getAccountInfo:async key=>key.equals(keys[1])?{owner:TOKEN_PROGRAM_ID}:null}),
   getSolana:async()=>({PublicKey,TOKEN_PROGRAM_ID,TOKEN_2022_PROGRAM_ID,getAssociatedTokenAddressSync}),submitTrade:async()=>{signed=true;}});
 await createFundedTradingController(app).handleFundedBuy();assert.equal(signed,false);assert.equal(app.fundedBuyPreview,null);
});
