import test from 'node:test';
import assert from 'node:assert/strict';
import {Keypair,SystemInstruction,PublicKey} from '@solana/web3.js';
import {NATIVE_MINT,TOKEN_PROGRAM_ID,decodeTransferCheckedInstruction} from '@solana/spl-token';
import {createTradeReferralQuoteProvider,validateTradeReferralQuote,tradeReferralSolClaims,tradeReferralPairedCoins,recordTradeReferral,loadTradeReferralClaims} from '../src/features/fees/trade-referrals-client.js';
import {appendTradeAppFee,submitTrade} from '../pump-trading.js';
import BN from 'bn.js';
import {claimReferralReward} from '../src/features/referrals/claim-reward.js';
import {summarizeReferralEarnings,referralClaimGroups} from '../src/features/referrals/claim-all.js';
import {recordTradeRecovery,readTradeRecovery,recordPreparedTradeRecovery} from '../src/features/experience/trade-recovery-store.js';
const keys=Array.from({length:7},()=>Keypair.generate().publicKey.toBase58());
const policy={version:'app-trade-referrals-v1',denominator:'10000000',levelUnits:['60000','25000','15000']};
const input={trader:keys[0],mint:keys[1],side:'buy',quoteMint:NATIVE_MINT.toBase58(),quoteDecimals:9,feeRaw:'1000000000',quoteAmountRaw:'100000000000'};
const config={APP_CLUSTER:'devnet',serviceFeeConfig:{cluster:'devnet',tradeRecipient:keys[2],policy:{tradeBps:100},tradeReferrals:{enabled:true,referralVault:keys[3],policy,policyRevision:2}}};
test('remote trade preparation refuses failed durable storage without leaving a submitted or uncertain original',()=>{
 const values=new Map(),storage={getItem:key=>values.get(key)||null,setItem(){throw Error('Storage unavailable');}};
 const row={signature:'4'.repeat(88),walletAddress:keys[0],mint:keys[1],side:'buy',broadcastUncertain:true,progress:'signed'};
 assert.throws(()=>recordPreparedTradeRecovery(row,{remoteMobile:true},storage),/recovery.*saved.*Nothing was submitted/);
 assert.equal(readTradeRecovery(storage).find(item=>item.signature===row.signature).broadcastUncertain,false);
 storage.setItem=(key,value)=>values.set(key,value);
 assert.equal(recordPreparedTradeRecovery(row,{remoteMobile:true},storage),true);
 const saved=readTradeRecovery(storage).find(item=>item.signature===row.signature);
 assert.equal(saved.persisted,true);assert.equal(saved.broadcastUncertain,true);assert.equal(saved.state,'pending');
 const browserWallet={...row,signature:'5'.repeat(88)};
 storage.setItem=()=>{throw Error('Storage unavailable');};
 assert.equal(recordPreparedTradeRecovery(browserWallet,{},storage),false);
 assert.equal(readTradeRecovery(storage).find(item=>item.signature===browserWallet.signature).broadcastUncertain,true);
 const descriptor=Object.getOwnPropertyDescriptor(globalThis,'localStorage');
 try{
  Object.defineProperty(globalThis,'localStorage',{configurable:true,get(){throw Error('Storage is blocked');}});
  assert.equal(recordPreparedTradeRecovery({...row,signature:'8'.repeat(88)},{}),false);
  assert.equal(readTradeRecovery(null).find(item=>item.signature==='8'.repeat(88)).broadcastUncertain,true);
 }finally{if(descriptor)Object.defineProperty(globalThis,'localStorage',descriptor);else delete globalThis.localStorage;}
});
const quote=(changes={})=>({id:'q1',cluster:'devnet',...input,tradeBps:100,treasury:keys[2],referralVault:keys[3],treasuryRaw:'990000000',referralRaw:'10000000',levels:[1,2,3].map((level,i)=>({level,recipient:keys[i+4],amountRaw:['6000000','2500000','1500000'][i]})),upline:keys.slice(4),policy,policyRevision:2,createdAt:new Date().toISOString(),expiresAt:new Date(Date.now()+120000).toISOString(),...changes});
test('quote provider freezes exact fee basis and rejects unavailable or altered quotes',async()=>{
 let body;const app={...config,captureWalletSession:()=>({address:input.trader}),walletSignIn:{ensure:async()=>true},assertWalletSessionCurrent:()=>{},apiRequest:async(path,options)=>{assert.equal(path,'/api/trade-referrals/quote');body=options.body;return {available:true,data:quote()};}};
 assert.equal((await createTradeReferralQuoteProvider(app)(input)).id,'q1');assert.equal(body.quoteAmountRaw,input.quoteAmountRaw);
 for(const change of [{feeRaw:'1'},{trader:keys[1]},{treasury:keys[1]},{referralRaw:'10000001'},{policyRevision:1},{expiresAt:'2000-01-01'},{levels:[{level:1,recipient:keys[4],amountRaw:'10000000'}]}])assert.throws(()=>validateTradeReferralQuote(quote(change),input,app));
 await assert.rejects(createTradeReferralQuoteProvider({...app,apiRequest:async()=>({available:false})})(input));
 assert.equal(createTradeReferralQuoteProvider({...config,APP_CLUSTER:'mainnet-beta'}),null);
 const withPool={...input,poolAddress:keys[6]};
 assert.equal(validateTradeReferralQuote(quote({poolAddress:keys[6]}),withPool,app).poolAddress,keys[6]);
 assert.throws(()=>validateTradeReferralQuote(quote(),withPool,app));
 assert.throws(()=>validateTradeReferralQuote(quote({poolAddress:keys[5]}),withPool,app));
});
test('SOL fees split into exact treasury and referral transfers with quote memo',async()=>{
 const instructions=[];const fee=await appendTradeAppFee(instructions,{userKey:new PublicKey(keys[0]),mint:new PublicKey(keys[1]),side:'buy',feePolicy:{feeOwner:keys[2],feeBps:100},quoteMint:NATIVE_MINT,quoteTokenProgram:TOKEN_PROGRAM_ID,quoteDecimals:9,gross:input.quoteAmountRaw,tradeReferralQuoteProvider:async()=>quote()});
 assert.equal(fee,1000000000);assert.deepEqual(instructions.slice(0,2).map(ix=>{const t=SystemInstruction.decodeTransfer(ix);return [t.toPubkey.toBase58(),String(t.lamports)];}),[[keys[2],'990000000'],[keys[3],'10000000']]);
 assert.equal(instructions.at(-1).data.toString(),'app-trade-referrals:q1');
});
test('paired-token fee transfers retain quote mint and decimals',async()=>{
 const mint=Keypair.generate().publicKey,instructions=[];
 await appendTradeAppFee(instructions,{userKey:new PublicKey(keys[0]),mint:new PublicKey(keys[1]),side:'buy',feePolicy:{feeOwner:keys[2],feeBps:100},quoteMint:mint,quoteTokenProgram:TOKEN_PROGRAM_ID,quoteDecimals:6,gross:input.quoteAmountRaw,tradeReferralQuoteProvider:async()=>quote({quoteMint:mint.toBase58(),quoteDecimals:6})});
 const transfers=instructions.filter(ix=>ix.programId.equals(TOKEN_PROGRAM_ID)).map(ix=>decodeTransferCheckedInstruction(ix));
 assert.deepEqual(transfers.map(ix=>[ix.keys.mint.pubkey.toBase58(),ix.data.decimals,String(ix.data.amount)]),[[mint.toBase58(),6,'990000000'],[mint.toBase58(),6,'10000000']]);
});
test('trade referral claims preserve distinct identity and asset units',async()=>{
 const claims=[{source:'app-trade-fee',quoteId:'q1',mint:keys[1],level:1,recipient:keys[0],amountRaw:'6000000',amountLamports:'6000000',asset:'SOL',quoteMint:NATIVE_MINT.toBase58(),quoteDecimals:9,status:'claimable'}, {source:'app-trade-fee',quoteId:'q2',mint:keys[1],level:1,recipient:keys[0],amountRaw:'2500000',asset:'USDC',quoteMint:keys[3],quoteDecimals:6,status:'claimable'}];
 assert.equal(tradeReferralSolClaims({claims}).length,1);assert.equal(summarizeReferralEarnings(claims).total.claimable,6000000n);
 assert.equal(tradeReferralPairedCoins({claims})[0].format(2500000n),'2.5 USDC');
 const groups=referralClaimGroups([...claims.slice(0,1),{...claims[0],quoteId:'q3'}]);assert.equal(groups.length,2);
 const claim=claims[0];let path;
 const proof=await claimReferralReward({session:{address:keys[0]},claim,ensureSession:async()=>true,assertCurrent:()=>{},request:async p=>{path=p;return {data:{...claim,status:'finalized',signature:'s',balanceDeltaVerified:true}};}});
 assert.equal(path,'/api/trade-referrals/claims/q1/1');assert.equal(proof.amountRaw,'6000000');
});
test('recovery preserves quote identity across receipt updates and reloads',()=>{
 const data=new Map(),storage={getItem:key=>data.get(key)||null,setItem:(key,value)=>data.set(key,value)};
 const signature='2'.repeat(88);
 recordTradeRecovery({signature,walletAddress:keys[0],mint:keys[1],side:'buy',tradeReferralQuoteId:'q1'},storage);
 recordTradeRecovery({signature,walletAddress:keys[0],mint:keys[1],side:'buy',progress:'confirmed'},storage);
 assert.equal(readTradeRecovery(storage).find(row=>row.signature===signature).tradeReferralQuoteId,'q1');
});
test('a referral quote that expires during wallet approval is never broadcast',async()=>{
 const wallet=Keypair.generate(),mint=Keypair.generate().publicKey,q=quote(),instructions=[];
 await appendTradeAppFee(instructions,{userKey:wallet.publicKey,mint,side:'buy',feePolicy:{feeOwner:keys[2],feeBps:100},quoteMint:NATIVE_MINT,quoteDecimals:9,gross:'100',tradeReferralQuoteProvider:null});
 const trade={side:'buy',mint,user:wallet.publicKey,inputAmount:1,slippagePercent:1,outputAmount:new BN(1),instructions,feePolicy:{tradeReferralQuote:q}};
 let sent=0;
 await assert.rejects(submitTrade({connection:{getLatestBlockhash:async()=>({blockhash:keys[1],lastValidBlockHeight:123}),sendRawTransaction:async()=>{sent++;throw Error('must not broadcast');}},
   provider:{signTransaction:async tx=>{tx.partialSign(wallet);q.expiresAt='2000-01-01';return tx;}},side:'buy',mint,user:wallet.publicKey,amount:1,preparedTrade:trade}),/referral quote expired/);
 assert.equal(sent,0);
});
test('saved trade receipt is cleared only for its exact finalized quote and signature',async()=>{
 const pending={tradeReferralQuoteId:'q1',signature:'sig1'};
 await assert.rejects(recordTradeReferral({apiRequest:async()=>({available:true,data:{status:'finalized',quote:{id:'different'},signature:'sig1'}})},pending));
 assert.equal(await recordTradeReferral({apiRequest:async()=>({available:true,data:{status:'finalized',finalized:true,quote:{id:'q1'},signature:'sig1'}})},pending),true);
});
test('disabling new quotes preserves existing commissions and their claim path',async()=>{
 const claim={source:'app-trade-fee',quoteId:'old-quote',mint:keys[1],level:1,recipient:keys[0],amountRaw:'6000000',amountLamports:'6000000',asset:'SOL',quoteMint:NATIVE_MINT.toBase58(),quoteDecimals:9,status:'claimable'};
 const app={...config,serviceFeeConfig:{...config.serviceFeeConfig,tradeReferrals:{...config.serviceFeeConfig.tradeReferrals,enabled:false,claimsEnabled:true}},
   apiRequest:async path=>{assert.equal(path,`/api/trade-referrals/claims?wallet=${keys[0]}`);return {available:true,data:{wallet:keys[0],claims:[claim]}};}};
 assert.equal(createTradeReferralQuoteProvider(app),null);
 const data=await loadTradeReferralClaims(app,{address:keys[0]});
 const summary=summarizeReferralEarnings(tradeReferralSolClaims(data));assert.equal(summary.total.claimable,6000000n);
 let path;const proof=await claimReferralReward({session:{address:keys[0]},claim:data.claims[0],ensureSession:async()=>true,assertCurrent:()=>{},
   request:async value=>{path=value;return {data:{...claim,status:'finalized',signature:'saved-payment',balanceDeltaVerified:true}};}});
 assert.equal(path,'/api/trade-referrals/claims/old-quote/1');assert.equal(proof.status,'finalized');
});
