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
export async function claimAllPaired({session,kind,load,mint=null,ensureSession,assertCurrent,request,together=null}) {
  const paidBySymbol=new Map();
  const outcome=await claimAllGroups({together,load:async()=>pairedCoins(await load(),kind).filter(coin=>coin.claimable>0n&&(!mint||coin.mint===mint))
    .map(coin=>({key:coin.mint,mint:coin.mint,amountLamports:0n,coin})),
  claimGroup:async(group,wrap)=>{
    const proof=await claimPairedCoin({session,mint:group.mint,kind,ensureSession,assertCurrent,request:wrap?wrap(request):request});
    if(proof.status==='verification-pending')return 'pending';
    const prior=paidBySymbol.get(group.coin.symbol)||{amount:0n,format:group.coin.format};
    prior.amount+=BigInt(proof.amountUnits||0);paidBySymbol.set(group.coin.symbol,prior);
    return proof.status==='partial'?'pending':'paid';
  }});
  return {...outcome,paidText:[...paidBySymbol.values()].filter(item=>item.amount>0n).map(item=>item.format(item.amount))};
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
  return parts.join(' ')||`No unclaimed ${noun} right now.`;
}
