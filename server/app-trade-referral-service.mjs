import {randomUUID} from 'node:crypto';
import {PublicKey} from '@solana/web3.js';
import {NATIVE_MINT,TOKEN_PROGRAM_ID,TOKEN_2022_PROGRAM_ID,getMint} from '@solana/spl-token';
import {createTradeReferralPolicy,allocateTradeReferralFee} from '../app-trade-referrals.js';
import {assertRpcNetwork} from '../solana-network.js';
import {v3ReferralUpline} from './v3-referral-entitlement.mjs';
import {verifyAppTradeReferralReceipt} from './app-trade-referral-receipt.mjs';
import {createAppTradeReferralClaims} from './app-trade-referral-claims.mjs';
import {verifyAppTradeReferralPool} from './app-trade-referral-pool.mjs';
import {selectDevnetGenerationAdmission} from './devnet-generation-admission.mjs';
const fail=(status,message)=>Object.assign(Error(message),{status});
const key=value=>{try{return new PublicKey(value).toBase58();}catch{throw fail(400,'A valid wallet or mint is required.');}};
const exact=value=>{if(typeof value!=='string'||! /^(0|[1-9]\d{0,39})$/.test(value))throw fail(400,'An exact raw quote amount is required.');return BigInt(value);};

export function createAppTradeReferralService({store,connection,cluster,treasury,referralSigner,readPolicy,now=Date.now,generation}) {
 const rpc=()=>typeof connection==='function'?connection():connection;
 const claims=createAppTradeReferralClaims({store,connection,cluster,referralSigner,now,generation});
 async function readiness(){
  if(cluster!=='devnet')return {ready:false,cluster,reason:'App trading-fee referrals require Devnet.'};
  const selected=selectDevnetGenerationAdmission(generation);if(selected){selected.assertStoreBindings({store});await selected.assertReleaseCurrent();return {ready:false,cluster,financialAdmission:false,reason:'Generation financial source permits are unavailable.'};}
  try{const signer=await referralSigner();const vault=key(signer?.publicKey),target=key(typeof treasury==='function'?treasury():treasury);
   if(typeof signer?.remoteSign!=='function'&&!(signer?.secretKey instanceof Uint8Array&&signer.secretKey.length===64))throw Error('The referral payout signing handle is unavailable.');
   if(signer?.remoteRole&&signer.remoteRole!=='referral')throw Error('The dedicated referral signer is required.');
   if(target===vault)throw Error('Referral vault and trading treasury must be distinct.');
   const active=await readPolicy();createTradeReferralPolicy(active?.split);
   if(!Number.isSafeInteger(active?.revision)||active.revision<=0||!Number.isInteger(active.tradeBps)||active.tradeBps<=0||active.tradeBps>500)throw Error('Published trade policy is unavailable.');
   return {ready:true,cluster,referralVault:vault,treasury:target};
  }catch{return {ready:false,cluster,reason:'Published trade policy or dedicated referral signer is unavailable.'};}
 }
 return {readiness,claims:claims.claims,claim:claims.claim,reservedLamports:claims.reservedLamports,
  async quote(input={}){
   const selected=selectDevnetGenerationAdmission(generation);if(selected){selected.assertStoreBindings({store});await selected.assertReleaseCurrent();return selected.prepareTradeFeeQuote(input);}
   const ready=await readiness();if(!ready.ready)throw fail(503,ready.reason);
   const trader=key(input.trader),mint=key(input.mint),quoteMint=key(input.quoteMint||NATIVE_MINT);
   if(!['buy','sell'].includes(input.side))throw fail(400,'Trade side must be buy or sell.');
   if([ready.treasury,ready.referralVault].includes(trader)||mint===quoteMint)throw fail(400,'Trade fee wallet identities must be distinct.');
   const amount=exact(input.quoteAmountRaw);if(amount<=0n||amount>18446744073709551615n)throw fail(400,'Quote amount must be a positive u64.');
   const client=rpc();await assertRpcNetwork(client,'devnet');
   let decimals=9;
   if(quoteMint!==String(NATIVE_MINT)){
    const account=await client.getAccountInfo(new PublicKey(quoteMint),'finalized');
    if(!account||![TOKEN_PROGRAM_ID,TOKEN_2022_PROGRAM_ID].some(program=>account.owner.equals(program)))throw fail(400,'Quote token mint is unavailable.');
    const token=await getMint(client,new PublicKey(quoteMint),'finalized',account.owner);decimals=token.decimals;
    if(token.tlvData.length)throw fail(400,'Quote token extensions are not supported for exact referral transfers.');
   }
   if(input.quoteDecimals!==decimals||decimals>12)throw fail(400,'Quote token decimals do not match the actual mint.');
   let poolAddress;
   if(input.poolAddress!==undefined){poolAddress=key(input.poolAddress);await verifyAppTradeReferralPool({connection:client,poolAddress,mint,quoteMint});}
   const active=await readPolicy(),policy=createTradeReferralPolicy(active.split),created=now();
   if(!Number.isSafeInteger(active.revision)||active.revision<=0||!Number.isInteger(active.tradeBps)||active.tradeBps<1||active.tradeBps>500)throw fail(503,'Published trade policy is unavailable.');
   const fee=(amount*BigInt(active.tradeBps)+9999n)/10000n;
   if(input.feeRaw!==undefined&&exact(input.feeRaw)!==fee)throw fail(409,'Reviewed app fee differs from the active trade fee. Refresh the quote.');
   const state=await store.read(),upline=v3ReferralUpline({creatorWallet:trader,attributions:state.referrals?.attributions,qualifiedAtMs:created});
   if(upline.includes(ready.referralVault))throw fail(409,'The dedicated payout vault cannot be a referral recipient.');
   const allocation=allocateTradeReferralFee({feeRaw:String(fee),trader,upline,policy});
   const quote={id:randomUUID(),cluster,trader,mint,side:input.side,quoteMint,quoteDecimals:decimals,quoteAmountRaw:String(amount),
    tradeBps:active.tradeBps,treasury:ready.treasury,referralVault:ready.referralVault,...allocation,upline,policy,policyRevision:active.revision,
    ...(poolAddress?{poolAddress}:{}),
    createdAt:new Date(created).toISOString(),expiresAt:new Date(created+300000).toISOString(),...(await selectDevnetGenerationAdmission(generation)?.tradeQuoteBinding())};
   await store.update(current=>{
    current.appTradeReferralQuotes||={};const rows=Object.values(current.appTradeReferralQuotes);
    const owned=rows.filter(row=>row.trader===trader),day=quote.createdAt.slice(0,10);
    if(owned.filter(row=>Date.parse(row.createdAt)>created-60000).length>=6)throw fail(429,'Too many fee quotes for this wallet. Retry in one minute.');
    if(rows.filter(row=>row.createdAt?.slice(0,10)===day).length>=2000)throw fail(429,'The daily trading referral quote limit was reached.');
    const pending=rows.filter(row=>!current.appTradeReferralReceipts?.[row.id]?.finalized&&current.appTradeReferralScans?.[row.id]?.status!=='complete');
    if(pending.length>=500||pending.filter(row=>row.trader===trader).length>=20)throw fail(429,'Previous fee quotes are still being verified. Retry shortly.');
    current.appTradeReferralQuotes[quote.id]=quote;
   });return quote;
  },
  async record({quoteId,signature}={}){
   if(cluster!=='devnet')throw fail(503,'App trading-fee referrals require Devnet.');
   const selected=selectDevnetGenerationAdmission(generation);if(selected){selected.assertStoreBindings({store});await selected.assertReleaseCurrent();}
   const state=await store.read(),quote=state.appTradeReferralQuotes?.[quoteId];if(!quote)throw fail(404,'Saved trade referral quote is unavailable.');
   if(Object.values(state.appTradeReferralReceipts||{}).some(row=>row.signature===signature&&row.quote.id!==quoteId))
    throw fail(409,'This trade signature already funded another quote.');
   const existing=state.appTradeReferralReceipts?.[quoteId];
   if(existing){if(existing.signature!==signature)throw fail(409,'This quote already has another trade receipt.');if(existing.finalized&&!selected)return existing;}
   const receipt=selected?await selected.verifyTradeFeeSource({quoteId,signature}):await verifyAppTradeReferralReceipt({connection:rpc(),quote,signature});
   return store.update(current=>{current.appTradeReferralReceipts||={};const rows=Object.values(current.appTradeReferralReceipts);
    if(rows.some(row=>row.signature===signature&&row.quote.id!==quoteId))throw fail(409,'This trade signature already funded another quote.');
    const prior=current.appTradeReferralReceipts[quoteId];if(prior&&prior.signature!==signature)throw fail(409,'This quote already has another trade receipt.');
    current.appTradeReferralReceipts[quoteId]=receipt;if(selected)selected.bindTradeFeeSource(current,{quoteId,verifiedReceipt:receipt});return receipt;});
  }
 };
}
