import {formatUnits} from '../shared/paired-claims.js';
import {allocateTradeReferralFee} from '../../../app-trade-referrals.js';
import {refreshServiceFees} from './service-fees-client.js';

const SOL='So11111111111111111111111111111111111111112';
const ADDRESS=/^[1-9A-HJ-NP-Za-km-z]{32,44}$/;
const raw=value=>typeof value==='string'&&/^(0|[1-9]\d*)$/.test(value);
const fail=()=>{throw new Error('Trading-fee referral proof is unavailable. Refresh the quote before signing.');};
const policyValid=policy=>policy?.version==='app-trade-referrals-v1'&&policy.denominator==='10000000'
  &&Array.isArray(policy.levelUnits)&&policy.levelUnits.length===3&&policy.levelUnits.every(raw)
  &&policy.levelUnits.reduce((sum,value)=>sum+BigInt(value),0n)<=10000000n;
export function validateTradeReferralConfig(config,cluster){
  if(config==null)return;
  if(typeof config.enabled!=='boolean')fail();
  if(config.claimsEnabled!==undefined&&typeof config.claimsEnabled!=='boolean')fail();
  if(!config.enabled)return;
  if(cluster!=='devnet'||!ADDRESS.test(config.referralVault)||!policyValid(config.policy)
    ||!Number.isSafeInteger(config.policyRevision)||config.policyRevision<0)fail();
}
export function validateTradeReferralQuote(quote,input,appState){
  const config=appState.serviceFeeConfig?.tradeReferrals;
  validateTradeReferralConfig(config,appState.APP_CLUSTER);
  if(!config?.enabled||!quote||quote.cluster!=='devnet'||!/^[-a-zA-Z0-9_]{1,128}$/.test(quote.id||''))fail();
  for(const field of ['trader','mint','side','quoteMint','quoteDecimals','feeRaw','quoteAmountRaw'])if(quote[field]!==input[field])fail();
  if((quote.poolAddress??null)!==(input.poolAddress??null))fail();
  if(quote.treasury!==appState.serviceFeeConfig.tradeRecipient||quote.referralVault!==config.referralVault
    ||quote.policyRevision!==config.policyRevision||!policyValid(quote.policy)||JSON.stringify(quote.policy)!==JSON.stringify(config.policy)
    ||quote.tradeBps!==appState.serviceFeeConfig.policy.tradeBps
    ||!raw(quote.feeRaw)||!raw(quote.treasuryRaw)||!raw(quote.referralRaw)
    ||!Number.isFinite(Date.parse(quote.createdAt))||Date.parse(quote.createdAt)>Date.now()+30000
    ||!(Date.parse(quote.expiresAt)>Date.now()+5000)||Date.parse(quote.expiresAt)<=Date.parse(quote.createdAt))fail();
  let expected;
  try{expected=allocateTradeReferralFee({feeRaw:quote.feeRaw,trader:quote.trader,upline:quote.upline,policy:quote.policy});}catch{fail();}
  if(expected.treasuryRaw!==quote.treasuryRaw||expected.referralRaw!==quote.referralRaw||JSON.stringify(expected.levels)!==JSON.stringify(quote.levels))fail();
  return quote;
}
const freeze=value=>{if(value&&typeof value==='object'){Object.values(value).forEach(freeze);Object.freeze(value);}return value;};
export function createTradeReferralQuoteProvider(appState){
  if(appState.APP_CLUSTER!=='devnet')return null;
  validateTradeReferralConfig(appState.serviceFeeConfig?.tradeReferrals,appState.APP_CLUSTER);
  if(!appState.serviceFeeConfig?.tradeReferrals?.enabled)return null;
  return async input=>{
    const session=appState.captureWalletSession?.();
    const ensure=()=>appState.ensureReferralSession?appState.ensureReferralSession(session,{interactive:true}):appState.walletSignIn?.ensure(session);
    if(!session||session.address!==input.trader||!await ensure())
      throw new Error('Sign in with your trading wallet to verify referral fees.');
    appState.assertWalletSessionCurrent(session);
    const response=await appState.apiRequest('/api/trade-referrals/quote',{method:'POST',body:input,signal:AbortSignal.timeout(12000)});
    appState.assertWalletSessionCurrent(session);
    if(!response.available)fail();
    return freeze(structuredClone(validateTradeReferralQuote(response.data,input,appState)));
  };
}
export async function loadTradeReferralClaims(appState,session,{signal}={}){
  if(appState.APP_CLUSTER!=='devnet')return {wallet:session.address,claims:[]};
  if(!appState.serviceFeeConfig)await refreshServiceFees(appState);
  const config=appState.serviceFeeConfig?.tradeReferrals;
  if(!config?.enabled&&!config?.claimsEnabled)return {wallet:session.address,claims:[]};
  const response=await appState.apiRequest(`/api/trade-referrals/claims?wallet=${encodeURIComponent(session.address)}`,signal?{signal}:undefined);
  if(!response.available||response.data?.wallet!==session.address||!Array.isArray(response.data.claims))throw new Error('Trading-fee referral claims are unavailable.');
  if(response.data.claims.some(row=>row.source!=='app-trade-fee'||row.recipient!==session.address||!raw(row.amountRaw)
    ||![1,2,3].includes(row.level)||!ADDRESS.test(row.quoteMint)||!Number.isInteger(row.quoteDecimals)||row.quoteDecimals<0||row.quoteDecimals>18
    ||(row.quoteMint===SOL&&(row.quoteDecimals!==9||row.amountLamports!==row.amountRaw))))throw new Error('Trading-fee referral claim amounts could not be verified.');
  return response.data;
}
export const tradeReferralSolClaims=data=>(data?.claims||[]).filter(row=>row.source==='app-trade-fee'&&row.quoteMint===SOL&&row.quoteDecimals===9)
  .map(row=>({...row,amountLamports:row.amountRaw}));
export function tradeReferralPairedCoins(data){
  const coins=new Map();
  for(const row of data?.claims||[]){
    if(row.source!=='app-trade-fee'||row.quoteMint===SOL)continue;
    const field={paid:'paid',claimable:'claimable','verification-pending':'pending','resume-ready':'pending'}[row.status];if(!field)continue;
    const key=`${row.mint}:${row.quoteMint}`,asset=typeof row.asset==='string'?row.asset:row.asset?.symbol;
    const symbol=asset&&!ADDRESS.test(asset)?asset:`${row.quoteMint.slice(0,4)}…${row.quoteMint.slice(-4)}`;
    if(!coins.has(key))coins.set(key,{mint:row.mint,quoteMint:row.quoteMint,paired:true,kind:'trade-referral',symbol,decimals:row.quoteDecimals,
      label:`${row.mint.slice(0,4)}…${row.mint.slice(-4)} · Trading fees`,earned:0n,paid:0n,claimable:0n,pending:0n,
      format:value=>`${formatUnits(value,row.quoteDecimals)} ${symbol}`});
    const coin=coins.get(key),amount=BigInt(row.amountRaw);coin[field]+=amount;coin.earned+=amount;
  }
  return [...coins.values()];
}
export async function recordTradeReferral(appState,{tradeReferralQuoteId,signature}){
  if(!tradeReferralQuoteId)return true;
  const response=await appState.apiRequest('/api/trade-referrals/record',{method:'POST',body:{quoteId:tradeReferralQuoteId,signature},signal:AbortSignal.timeout(15000)});
  if(!response.available||response.data?.status!=='finalized'||response.data.finalized!==true
    ||response.data.signature!==signature||response.data.quote?.id!==tradeReferralQuoteId)
    throw new Error('Trading-fee referral receipt is awaiting verification.');
  return true;
}

// The shared payout rows keep their typography and framing. Their key amounts
// use the existing owning gold role, including runtime metric decorations.
export function applyTradeReferralMetricRoles(panel){
  if(!panel)return;
  for(const node of panel.querySelectorAll(':scope > .referral-ledger-row strong, .referral-earnings-levels .referral-ledger-row > span, .referral-earnings-coins .referral-ledger-row > span, .earnings-claim-coins .referral-ledger-row > span, .payout-asset-amount, [data-trade-referral-amount]')){
    if(node.closest('button'))continue;
    node.style.color='var(--calm-headline)';
    node.style.setProperty('--metric-neutral-color','var(--calm-headline)');
    node.dataset.metricValue='';
  }
}
