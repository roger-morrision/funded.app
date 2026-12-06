import {PublicKey} from '@solana/web3.js';
import {deriveMintAutomationV3,verifyMintAutomationV3} from '../mint-automation-v3.js';
import {referralEntitlementWindow} from './referral-entitlement-expiry.mjs';

// Pooled referral rewards (Devnet). A coin whose immutable automation record names the
// referral pool wallet in all three referral slots has its three referral vaults swept
// to that wallet in batches. Entitlements stay three-level and are kept in the app ledger,
// credited only from finalized sweeps; one claim pays a wallet's whole unclaimed balance.
// Coins whose record already names their referrers keep the per-level claim path.
export const REFERRAL_POOL_LEVELS=Object.freeze([1,2,3]);
export const REFERRAL_POOL_MINTS='v3ReferralPoolMints';
export const REFERRAL_POOL_CLAIMS='v3ReferralPoolClaims';
export const referralPoolLedger=level=>`v3ReferralPoolSweep${level}`;
export const REFERRAL_POOL_BUCKETS=Object.freeze([REFERRAL_POOL_MINTS,REFERRAL_POOL_CLAIMS,...REFERRAL_POOL_LEVELS.map(referralPoolLedger)]);
const ACTIVE_CLAIM=new Set(['executing','verification-pending','paid']);

export function referralPoolWallet(env=process.env,cluster='devnet'){
  if(cluster!=='devnet'||env.FUNDED_V3_REFERRAL_POOL_ENABLED!=='true')return null;
  try{
    const key=new PublicKey(String(env.FUNDED_V3_REFERRAL_POOL_WALLET||'').trim());
    return key.equals(PublicKey.default)?null:key.toBase58();
  }catch{return null;}
}

export const legacyAutomationRecipients=(env,upline=[])=>
  [env.FUNDED_V3_OPERATIONS_RECIPIENT,...[0,1,2].map(index=>upline?.[index]||PublicKey.default)];

// Chooses the four immutable automation recipients every payout path must agree on.
// An existing record keeps whatever it already names; only a coin without a record
// (new launches) is set up with the pool wallet. A pooled record is remembered so the
// planner can schedule its sweeps without reading the chain.
export async function automationRecipients({connection,programId,mint,creator,policy,upline=[],
  env=process.env,cluster='devnet',store=null,now=()=>new Date().toISOString()}){
  const legacy=legacyAutomationRecipients(env,upline);
  const pool=referralPoolWallet(env,cluster);
  if(!pool)return{recipients:legacy,pooled:false};
  const pooled=[env.FUNDED_V3_OPERATIONS_RECIPIENT,pool,pool,pool];
  const info=await connection.getAccountInfo(deriveMintAutomationV3(programId,mint),'finalized');
  if(!info)return{recipients:pooled,pooled:true};
  if(!verifyMintAutomationV3(info,{programId,mint,creator,policy,recipients:pooled}))return{recipients:legacy,pooled:false};
  if(store&&!(await store.read())[REFERRAL_POOL_MINTS]?.[mint]){
    await store.update(state=>{(state[REFERRAL_POOL_MINTS]||={})[mint]||={mint,wallet:pool,verifiedAt:now()};});
  }
  return{recipients:pooled,pooled:true};
}

export const isPooledReferralMint=(state,mint)=>Boolean(state?.[REFERRAL_POOL_MINTS]?.[mint]);

// Every finalized sweep becomes one entitlement row per collection and level. A level
// without a referrer is retained by the app; earned rows expire 30 days after settlement.
export function referralPoolEntries(state,{env=process.env,now=Date.now()}={}){
  const rows=[];
  for(const level of REFERRAL_POOL_LEVELS){
    for(const [source,sweep] of Object.entries(state?.[referralPoolLedger(level)]||{})){
      if(sweep?.status!=='finalized'||sweep.balanceDeltaVerified!==true||!/^[1-9]\d*$/.test(String(sweep.amount||'')))continue;
      const recipient=state.v3Settlements?.[source]?.referralUpline?.[level-1]||null;
      const window=referralEntitlementWindow({collection:state.collections?.[source],env,now});
      rows.push({key:`${source}:${level}`,collectionSignature:source,level,mint:sweep.mint,amountLamports:String(sweep.amount),
        recipient,sweepSignature:sweep.signature,expiresAt:window.expiresAt,expired:window.expired});
    }
  }
  return rows.sort((a,b)=>a.key<b.key?-1:a.key>b.key?1:0);
}

export function referralPoolClaimFor(state,wallet){
  return Object.values(state?.[REFERRAL_POOL_CLAIMS]||{})
    .find(claim=>claim?.wallet===wallet&&['executing','verification-pending'].includes(claim.status))||null;
}

export function referralPoolBalance(state,wallet,options={}){
  const covered=new Map();
  for(const claim of Object.values(state?.[REFERRAL_POOL_CLAIMS]||{}))
    if(ACTIVE_CLAIM.has(claim?.status))for(const key of claim.entries||[])covered.set(key,claim);
  const mine=referralPoolEntries(state,options).filter(row=>row.recipient===wallet);
  const rows=mine.map(row=>{
    const claim=covered.get(row.key);
    return{...row,status:claim?.status==='paid'?'paid':claim?'verification-pending':row.expired?'expired':'claimable',
      ...(claim?{claimId:claim.id,payoutSignature:claim.pendingSignature||null}:{})};
  });
  const sum=status=>rows.filter(row=>row.status===status).reduce((total,row)=>total+BigInt(row.amountLamports),0n);
  return{wallet,rows,claimableLamports:String(sum('claimable')),paidLamports:String(sum('paid')),
    pendingLamports:String(sum('verification-pending')),expiredLamports:String(sum('expired')),
    pendingClaim:referralPoolClaimFor(state,wallet)};
}

// Picks unclaimed rows soonest-expiring first up to the per-claim limit; the rest stay claimable.
export function selectReferralPoolClaim(balance,maxLamports){
  const picked=[];let total=0n;
  const due=row=>Date.parse(row.expiresAt||'')||Number.MAX_SAFE_INTEGER;
  for(const row of balance.rows.filter(item=>item.status==='claimable').sort((a,b)=>due(a)-due(b)||(a.key<b.key?-1:1))){
    const amount=BigInt(row.amountLamports);
    if(total+amount>maxLamports)continue;
    picked.push(row.key);total+=amount;
  }
  return{entries:picked,amountLamports:total};
}
