import {claimAllGroups} from './claim-all-loop.js';
import {projectPairedReceipts} from './paired-receipt-projection.js';

const hex=s=>typeof s==='string'&&/^[a-f0-9]{64}$/.test(s);
const address=s=>typeof s==='string'&&/^[1-9A-HJ-NP-Za-km-z]{32,44}$/.test(s);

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

// Each explicit click requests one bounded keyset page. Keep prior receipt
// identities only when wallet, X identity, generation and balances still match.
function mergeReceiptPage(previous,next){
  const cursor=previous.nextReceiptCursor;
  if(!next?.enabled||next.wallet!==previous.wallet||!previous.receiptScope||next.receiptScope!==previous.receiptScope
    ||!Array.isArray(next.claims)||next.receiptsIncomplete&&(!next.nextReceiptCursor||next.nextReceiptCursor<=cursor))throw Error();
  const id=row=>[row.mint,row.kind,row.level||0,row.quoteMint,row.decimals].join(':');
  const prior=new Map(previous.claims.map(row=>[id(row),row]));
  if(next.claims.length!==prior.size)throw Error();
  const claims=next.claims.map(row=>{
    const before=prior.get(id(row));
    if(!before||before.earnedUnits!==row.earnedUnits||before.claimableUnits!==row.claimableUnits
      ||before.releasedUnits!==row.releasedUnits||before.recovery&&row.recovery)throw Error();
    const merged={...row};
    if(before.recovery)merged.recovery=before.recovery;
    if(before.receiptPending)merged.receiptPending=true;
    if(row.kind==='x'){
      const released=BigInt(row.claimedUnits)+BigInt(row.pendingUnits);
      const paid=BigInt(row.claimedUnits)+BigInt(before.claimedUnits);
      if(paid>released)throw Error();
      merged.claimedUnits=String(paid);merged.pendingUnits=String(released-paid);
    }
    return merged;
  });
  return {...next,claims};
}

export function mountReceiptContinuation(panel,{appState,session,data,refresh,kind}){
  if(!data||!session?.address||session.address!==data.wallet)return;
  if(panel.hidden)return;
  const document=panel.ownerDocument;
  function control(type,cursor,label){
    if(!hex(cursor))return;
    panel.hidden=false;
    const button=document.createElement('button');button.className='secondary-button';button.type='button';
    button.textContent=label;button.style.minHeight='44px';
    button.addEventListener('click',async()=>{
      if(panel.dataset.claiming||button.disabled)return;
      const enabled=[...panel.querySelectorAll('button:not(:disabled)')];
      panel.dataset.claiming='true';
      for(const node of enabled)node.disabled=true;
      try{
        appState.assertWalletSessionCurrent(session);
        const response=await appState.apiRequest('/api/paired-claims?wallet='+encodeURIComponent(session.address)+'&'+type+'='+cursor);
        if(!button.isConnected)return;
        appState.assertWalletSessionCurrent(session);
        const page=mergeReceiptPage(data,response.data);
        cache.set(session.address,{at:Date.now(),promise:Promise.resolve(page)});
        delete panel.dataset.claiming;
        await refresh(page);
      }catch{appState.showToast('Receipt history changed or is unavailable. Refresh your rewards.');}
      finally{delete panel.dataset.claiming;for(const node of enabled)if(node.isConnected)node.disabled=false;}
    });
    panel.append(button);
  }
  if(data.receiptsIncomplete){
    const note=document.createElement('p');note.className='field-help';
    note.textContent='Receipt history is incomplete. Only verified payments are counted.';
    panel.append(note);
    control('receiptAfter',data.nextReceiptCursor,'Load more receipts');
  }
}

function savedReceipt(row) {
  const r=row.recovery;
  if(!r||typeof r.generationId!=='string'||!/^[a-zA-Z0-9_-]{1,96}$/.test(r.generationId)
    ||typeof r.intentId!=='string'||!/^[a-f0-9]{64}$/.test(r.intentId)
    ||typeof r.quoteMint!=='string'||!/^[1-9A-HJ-NP-Za-km-z]{32,44}$/.test(r.quoteMint)
    ||r.quoteMint!==row.quoteMint||r.decimals!==row.decimals||!exactUnits(r.amountUnits)||BigInt(r.amountUnits)<=0n)return null;
  return r;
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
    if(savedReceipt(row))coin.checkReceipt=true;
    if(row.receiptPending)coin.receiptPending=true;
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
  if(kind==='x')throw new Error('The saved X claim is unavailable.');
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
export async function claimAllPaired({appState,session,kind,load,mint=null,ensureSession,assertCurrent,request,together=null}) {
  const paidBySymbol=new Map(),paidCoins=new Set(),checked=new Set();
  let unavailable=false;
  const outcome=await claimAllGroups({together,load:async()=>{
    try{
      const data=await load(),missing=!Array.isArray(data?.claims),blocked=missing||data.enabled===false||data.kinds?.[kind]===false||Boolean(data.executionUnavailable);
      const receipts=new Map();
      if(missing||data.enabled===false)unavailable=true;
      for(const row of missing?[]:data.claims){
        if(!row||typeof row!=='object')throw new Error('Missing pair-token balance.');
        if(row.kind!==kind)continue;
        const receipt=savedReceipt(row);
        if(receipt&&data.enabled===true&&data.wallet===session.address){
          const saved=receipts.get(row.mint)||[];
          if(!saved.some(r=>r.intentId===receipt.intentId))saved.push(receipt);
          receipts.set(row.mint,saved);
        }
        if(typeof row.mint!=='string'||!/^[1-9A-HJ-NP-Za-km-z]{1,44}$/.test(row.mint)
          ||!['earnedUnits','claimedUnits','claimableUnits'].every(field=>exactUnits(row[field]))
          ||row.pendingUnits!==undefined&&!exactUnits(row.pendingUnits)
          ||!Number.isInteger(row.decimals)||row.decimals<0||row.decimals>255)
          throw new Error('Pair-token balance could not be verified.');
      }
      const groups=[];
      for(const coin of pairedCoins(missing?null:data,kind)){
        if(mint&&mint!==coin.mint)continue;
        const saved=receipts.get(coin.mint);
        if(saved){
          for(const receipt of saved)if(!checked.has(receipt.intentId))
            groups.push({key:receipt.intentId,mint:coin.mint,amountLamports:0n,coin,receipt});
        }else if(coin.claimable>0n){
          const refused=blocked||kind==='x';
          unavailable||=refused;
          groups.push({key:coin.mint,mint:coin.mint,amountLamports:0n,coin,unavailable:refused});
        }
      }
      if(!receipts.size&&blocked)unavailable=true;
      return groups;
    }catch{
      // A failed read must not reject another asset's already completed payout.
      unavailable=true;return [];
    }
  },
  claimGroup:async(group,wrap)=>{
    // Keep unavailable entitlements in the list and report each coin separately,
    // so another asset paid by the same click retains its successful result.
    if(group.unavailable){assertCurrent(session);throw new Error(unavailableMessage);}
    let proof;
    if(group.receipt){
      // This operation can only inspect an existing original. It must never
      // enter the wallet approval wrapper, even on an unexpected response.
      const {intentId,generationId,quoteMint,decimals,amountUnits}=group.receipt;
      checked.add(intentId);assertCurrent(session);
      const response=await request(`/api/tokens/${encodeURIComponent(group.mint)}/paired-claim/${kind}`,
        {method:'POST',body:{generationId,intentId,recoveryOnly:true}});
      assertCurrent(session);proof=response.data;
      if(proof?.generationId!==generationId||proof.intentId!==intentId||proof.wallet!==session.address
        ||proof.kind!==kind||proof.mint!==group.mint||proof.quoteMint!==quoteMint||proof.decimals!==decimals
        ||proof.originalOnly!==true||proof.financialAdmission!==false||!['verification-pending','paid'].includes(proof.status)
        ||proof.status==='paid'&&proof.amountUnits!==amountUnits)throw new Error('The saved pair-token receipt could not be verified.');
    }else proof=await claimPairedCoin({session,mint:group.mint,kind,ensureSession,assertCurrent,request:wrap?wrap(request):request});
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

// A receipt button uses exactly the displayed journal IDs. Never reload and
// substitute a newer claim, use the approval coordinator, or enter SOL claims.
export async function checkPairedReceipts({appState,session,data,kind,mint}){
  const rows=data?.claims?.filter(row=>row.mint===mint&&row.kind===kind&&savedReceipt(row));
  if(!rows?.length||data.wallet!==session.address||data.enabled!==true)return;
  const result=await claimAllPaired({appState,session,kind,mint,load:()=>({...data,claims:rows}),
    assertCurrent:current=>appState.assertWalletSessionCurrent(current),request:(...args)=>appState.apiRequest(...args)});
  cache.delete(session.address);
  appState.showToast(combinedClaimMessage(null,result,null,'pair-token rewards'));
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
