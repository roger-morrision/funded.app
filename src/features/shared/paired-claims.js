import {claimAllGroups} from './claim-all-loop.js';

// Pair-token coins (paired with USDC or another token) keep creator fees, X rewards and
// referral bonus in the coin's vaults until claimed, in that token. These helpers load them,
// turn them into panel rows next to the SOL coins, and claim one coin or all of them.
export const formatUnits=(raw,decimals)=>{
  const amount=BigInt(raw||0),scale=10n**BigInt(Number.isInteger(decimals)?decimals:0);
  const whole=amount/scale,fraction=String(amount%scale).padStart(String(scale).length-1,'0').replace(/0+$/,'');
  return `${whole}${fraction?`.${fraction}`:''}`;
};

const cache=new Map();
// One listing per wallet is shared by the panels refreshed together (5 seconds).
export async function loadPairedClaims(appState,session,{fresh=false}={}) {
  const key=session.address,hit=cache.get(key);
  if(!fresh&&hit&&Date.now()-hit.at<5000)return hit.promise;
  const promise=appState.apiRequest(`/api/paired-claims?wallet=${encodeURIComponent(session.address)}`)
    .then(result=>result.data?.wallet===session.address?result.data:null).catch(()=>null);
  cache.set(key,{at:Date.now(),promise});
  return promise;
}

// One row per coin for a kind; referral levels of a coin are added together with a level split.
export function pairedCoins(data,kind) {
  const coins=new Map();
  for(const row of data?.claims||[]){
    if(row.kind!==kind)continue;
    const meta=data.coins?.[row.mint]||{};
    if(!coins.has(row.mint))coins.set(row.mint,{mint:row.mint,paired:true,kind,symbol:row.symbol,decimals:row.decimals,
      label:meta.symbol?`$${meta.symbol}`:meta.name||`${row.mint.slice(0,4)}…${row.mint.slice(-4)}`,
      earned:0n,paid:0n,claimable:0n,pending:0n,levels:[],
      format:value=>`${formatUnits(value,row.decimals)} ${row.symbol}`});
    const coin=coins.get(row.mint);
    coin.earned+=BigInt(row.earnedUnits);coin.paid+=BigInt(row.claimedUnits);
    coin.claimable+=BigInt(row.claimableUnits);coin.pending+=BigInt(row.pendingUnits||0);
    if(row.level)coin.levels.push(`L${row.level} ${coin.format(row.earnedUnits)}`);
  }
  for(const coin of coins.values())if(coin.levels.length)coin.detail=coin.levels.join(' · ');
  return [...coins.values()].filter(coin=>coin.earned>0n);
}

// Unclaimed totals per token, e.g. ["12.5 USDC"].
export function pairedTotals(coins,field='claimable') {
  const totals=new Map();
  for(const coin of coins){const prior=totals.get(coin.symbol)||{amount:0n,format:coin.format};prior.amount+=coin[field];totals.set(coin.symbol,prior);}
  return [...totals.values()].filter(item=>item.amount>0n).map(item=>item.format(item.amount));
}

export async function claimPairedCoin({session,mint,kind,ensureSession,assertCurrent,request}) {
  assertCurrent(session);
  if(!await ensureSession(session))throw new Error('Sign in with your wallet again to claim.');
  assertCurrent(session);
  const result=await request(`/api/tokens/${encodeURIComponent(mint)}/paired-claim/${kind}`,{method:'POST',body:{}});
  assertCurrent(session);
  const proof=result.data;
  if(proof?.mint!==mint||proof.kind!==kind)throw new Error(proof?.error||'Claim verification is unavailable.');
  if(!['paid','partial','verification-pending'].includes(proof.status))throw new Error(proof.error||'The claim could not be completed.');
  return proof;
}

// Claims every pair-token coin of a kind (or one coin) in turn; returns per-token paid totals.
const unavailableMessage='Pair-token payouts are temporarily unavailable. Check your unpaid rewards again later.';
const exactUnits=value=>typeof value==='string'&&/^(0|[1-9]\d*)$/.test(value);
export async function claimAllPaired({session,kind,load,mint=null,ensureSession,assertCurrent,request,together=null}) {
  const paidBySymbol=new Map(),paidCoins=new Set();
  let unavailable=false;
  const outcome=await claimAllGroups({together,load:async()=>{
    try{
      const data=await load(),missing=!Array.isArray(data?.claims),blocked=missing||data.enabled===false||data.kinds?.[kind]===false||Boolean(data.executionUnavailable);
      unavailable||=blocked;
      for(const row of missing?[]:data.claims){
        if(!row||typeof row!=='object')throw new Error('Missing pair-token balance.');
        if(row.kind!==kind)continue;
        if(typeof row.mint!=='string'||!/^[1-9A-HJ-NP-Za-km-z]{1,44}$/.test(row.mint)
          ||!['earnedUnits','claimedUnits','claimableUnits'].every(field=>exactUnits(row[field]))
          ||row.pendingUnits!==undefined&&!exactUnits(row.pendingUnits)
          ||!Number.isInteger(row.decimals)||row.decimals<0||row.decimals>255)
          throw new Error('Pair-token balance could not be verified.');
      }
      return pairedCoins(missing?null:data,kind).filter(coin=>coin.claimable>0n&&(!mint||coin.mint===mint))
        .map(coin=>({key:coin.mint,mint:coin.mint,amountLamports:0n,coin,unavailable:blocked}));
    }catch{
      // A failed read must not reject another asset's already completed payout.
      unavailable=true;return [];
    }
  },
  claimGroup:async(group,wrap)=>{
    // Keep unavailable entitlements in the list and report each coin separately,
    // so another asset paid by the same click retains its successful result.
    if(group.unavailable){assertCurrent(session);throw new Error(unavailableMessage);}
    const proof=await claimPairedCoin({session,mint:group.mint,kind,ensureSession,assertCurrent,request:wrap?wrap(request):request});
    if(proof.status==='verification-pending')return 'pending';
    if(!exactUnits(proof.amountUnits))throw new Error('The paid pair-token amount could not be verified. Check this claim again.');
    const amount=BigInt(proof.amountUnits);
    const prior=paidBySymbol.get(group.coin.symbol)||{amount:0n,format:group.coin.format};
    prior.amount+=amount;paidBySymbol.set(group.coin.symbol,prior);
    if(amount>0n)paidCoins.add(group.mint);
    return proof.status==='partial'?'pending':'paid';
  }});
  return {...outcome,paidCoins:paidCoins.size,unavailable,paidText:[...paidBySymbol.values()].filter(item=>item.amount>0n).map(item=>item.format(item.amount))};
}

// Merges the SOL and pair-token outcomes of one click into one message.
export function combinedClaimMessage(solResult,pairedResult,formatSol,noun) {
  const paid=[...(solResult?.paidLamports>0n?[`${formatSol(solResult.paidLamports.toString())} SOL`]:[]),...(pairedResult?.paidText||[])];
  const coins=(solResult?.paidCoins||0)+(pairedResult?.paidCoins||0);
  const pending=(solResult?.pending||0)+(pairedResult?.pending||0);
  const failures=[...(solResult?.failures||[]),...(pairedResult?.failures||[])];
  const parts=[];
  if(paid.length)parts.push(`${paid.join(' + ')} paid from ${coins} coin${coins===1?'':'s'}.`);
  if(pending)parts.push(`${pending} payout${pending===1?' is':'s are'} still being verified; check again shortly.`);
  if(failures.length)parts.push(`${failures.length} could not be paid now: ${failures[0].error}`);
  if(pairedResult?.unavailable&&!pairedResult.failures?.length)parts.push(unavailableMessage);
  return parts.join(' ')||`No unclaimed ${noun} right now.`;
}
