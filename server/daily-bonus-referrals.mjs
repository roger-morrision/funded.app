import {PublicKey} from '@solana/web3.js';
import {isDeepStrictEqual} from 'node:util';
import {bonusQuoteAsset} from './daily-bonus-usd-score.mjs';
import {requireGenerationBoundaryAdmission} from './devnet-generation-financial-boundary.mjs';
import {inspectGenerationDailyFee} from './devnet-generation-daily-boundary.mjs';

export const THREE_LEVEL_REFERRAL_SCORING='three-level-full-fees-v1';
export function assertReferralScoring(rule){
  if(rule!==undefined&&rule!==THREE_LEVEL_REFERRAL_SCORING)throw new Error('Unknown Daily bonus referral scoring rule.');
}
// These are the settlement/quote's frozen first-touch edges, never a current
// referral directory lookup. A repeated ancestor is a cycle, even at another level.
export function bonusReferralUpline(upline,origin){
  if(!Array.isArray(upline)||upline.length>3)throw new Error('Daily bonus referral upline must be frozen for all three levels.');
  const seen=new Set([new PublicKey(origin).toBase58()]);
  return upline.map(value=>{
    if(value==null)return null;
    const key=new PublicKey(value).toBase58();
    if(key===PublicKey.default.toBase58())return null;
    if(seen.has(key))throw new Error('Daily bonus referral upline has a self-referral, duplicate or cycle.');
    seen.add(key);return key;
  });
}
export function bonusReferralFields(upline,origin,rule){
  assertReferralScoring(rule);
  if(rule)return {referralUpline:bonusReferralUpline(upline,origin)};
  return {};
}

// App fee receipts contribute ranking evidence only. Independently re-read the
// exact frozen quote's transfers; an API paid/finalized flag is not a proof.
export async function readBonusReferralTrades({state,connection,cluster,window,
  referralScoring,score,signal,verifyReceipt,assertCoverage,generation}){
  generation=requireGenerationBoundaryAdmission(generation);
  assertReferralScoring(referralScoring);
  if(!referralScoring)return {};
  const coverage=assertCoverage||(await import('./app-trade-referral-backfill.mjs')).assertAppTradeReferralCoverage;
  coverage({state,window,cluster});
  const referralTrades=[],seen=new Set();
  for(const [id,receipt] of Object.entries(state.appTradeReferralReceipts||{})){
    signal?.throwIfAborted();
    const quote=receipt.quote;
    if(quote?.cluster!==cluster)continue;
    if(id!==quote.id||!receipt.signature||!isDeepStrictEqual(state.appTradeReferralQuotes?.[id],quote))
      throw new Error('Daily bonus app fee receipt differs from its frozen quote identity.');
    const createdAt=Date.parse(quote.createdAt),expiresAt=Date.parse(quote.expiresAt);
    if(!Number.isSafeInteger(createdAt)||!Number.isSafeInteger(expiresAt)||expiresAt<=createdAt)
      throw new Error('Daily bonus app fee quote time bounds are invalid.');
    // Bound archival reads with the immutable quote's entire possible execution
    // interval, including the verifier's one-second clock skew. Receipt flags
    // and cached blockTime must never decide whether a fee can enter the window.
    if(createdAt-1000>=window.end*1000||expiresAt<window.start*1000)continue;
    const upline=bonusReferralUpline(quote.upline,quote.trader);
    // A fee with no eligible recipient cannot alter any referral score. It
    // needs neither archival proof nor a historical price feed for this category.
    if(!upline.some(Boolean))continue;
    if(seen.has(receipt.signature))throw new Error('Conflicting Daily bonus app fee receipt identity.');
    seen.add(receipt.signature);
    if(receipt.finalized!==true)return {complete:false,reason:'Waiting for finalized app trading-fee referral receipt coverage.'};
    const verify=verifyReceipt||(await import('./app-trade-referral-receipt.mjs')).verifyAppTradeReferralReceipt;
    const proof=await verify({connection,quote,signature:receipt.signature});
    if(!proof||proof.finalized!==true||proof.signature!==receipt.signature||!Number.isSafeInteger(proof.blockTime))
      throw new Error('Daily bonus app trading-fee receipt proof is unavailable.');
    if(proof.blockTime<window.start||proof.blockTime>=window.end)continue;
    const event=await inspectGenerationDailyFee({generation,quoteId:quote.id,signature:receipt.signature,quote,receipt:proof});
    let asset;
    try{asset=bonusQuoteAsset(proof.quoteMint,cluster);}
    catch(error){throw new Error(`Daily bonus referral ranking is blocked: ${error.message}`,{cause:error});}
    if(asset.decimals!==proof.quoteDecimals)throw new Error('App fee receipt quote asset decimals differ.');
    if(!/^[1-9]\d*$/.test(String(proof.feeRaw)))throw new Error('App fee receipt must prove exact full collected fees.');
    const value={signature:receipt.signature,quoteId:quote.id,quote:structuredClone(quote),mint:quote.mint,trader:quote.trader,
      blockTime:proof.blockTime,finalized:true,referralUpline:bonusReferralUpline(proof.upline,quote.trader),
      feeRaw:String(proof.feeRaw),...(event?{generationSource:event.descriptor}:{})};
    if(score)Object.assign(value,await score({quoteMint:proof.quoteMint,cluster,amountRaw:proof.feeRaw,at:proof.blockTime,signal}));
    else{
      if(asset.asset!=='SOL')throw new Error('App token fee referral scores require common USD price evidence; SOL lamports cannot mix assets.');
      value.amountLamports=String(proof.feeRaw);
    }
    referralTrades.push(value);
  }
  return {referralTradesVersion:1,referralTrades,referralTradeCoverage:[...new Set(referralTrades.map(row=>row.mint))].sort()
    .map(mint=>({mint,complete:true,scope:'app-fee-quote-receipts'}))};
}
