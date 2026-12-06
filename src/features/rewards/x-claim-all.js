import {claimXRewardsBatch} from './claim-x-reward.js';
import {claimAllGroups,claimAllMessage,claimAllButton,lamportsToSol} from '../shared/claim-all-loop.js';

// X rewards stay in each coin's vault until the X account owner claims, and keep adding up
// with every fee collection. One "Claim all X rewards" click pays every coin with ready
// rewards in turn; each coin's payout already combines all of its ready collections.
export function xClaimGroups(claims=[]) {
  const groups=new Map();
  for(const claim of claims){
    if(claim?.scope!=='per-mint-v3'||claim.receiptVerified===true||!claim.canPrepare)continue;
    let amount;try{amount=BigInt(claim.amountLamports);}catch{continue;}
    if(!groups.has(claim.mint))groups.set(claim.mint,{key:claim.mint,mint:claim.mint,amountLamports:0n,count:0});
    const group=groups.get(claim.mint);group.amountLamports+=amount;group.count++;
  }
  return [...groups.values()];
}

export async function claimAllXRewards({session,load,ensureSession,assertCurrent,request,maxSteps=60}) {
  return claimAllGroups({maxSteps,load:async()=>xClaimGroups(await load()),claimGroup:async group=>{
    const proof=await claimXRewardsBatch({session,mint:group.mint,ensureSession,assertCurrent,request});
    return proof.status==='paid'?'paid':'pending';
  }});
}

// Renders (or clears) the "Claim all X rewards" bar above the Rewards list.
export function renderXClaimAll(appState,claims,{document=globalThis.document}={}) {
  const list=document.querySelector('#sol-claim-list');
  if(!list||!Array.isArray(claims))return;
  let bar=document.querySelector('#x-claim-all-bar');
  if(!bar){bar=document.createElement('div');bar.id='x-claim-all-bar';bar.className='x-claim-all-bar';list.before(bar);}
  bar.replaceChildren();
  const groups=xClaimGroups(claims);
  const total=groups.reduce((sum,group)=>sum+group.amountLamports,0n);
  bar.hidden=total<=0n;
  if(bar.hidden)return;
  const session=appState.captureWalletSession?.();
  const xConnected=document.querySelector('#x-sign-in')?.dataset.connected==='true';
  const button=claimAllButton({label:'Claim all X rewards',amountLamports:total,id:'x-claim-all',onClaim:async()=>{
    const current=appState.captureWalletSession?.();
    if(!current?.address){appState.showToast('Connect the wallet that should receive your X rewards.');return;}
    try{
      const outcome=await claimAllXRewards({session:current,
        load:async()=>(await appState.apiRequest('/api/x-fee/claims')).data?.claims||[],
        ensureSession:s=>appState.walletSignIn.ensure(s,{interactive:true}),assertCurrent:s=>appState.assertWalletSessionCurrent(s),
        request:(...args)=>appState.apiRequest(...args)});
      appState.showToast(claimAllMessage(outcome,lamportsToSol,'X rewards'));
    }catch(error){appState.showToast(error.message||'X reward claim unavailable.');}
    await appState.refreshXClaims();
  }});
  button.disabled=!xConnected||!session?.address;
  if(button.disabled)button.title='Sign in with X and connect your receiving wallet first.';
  const note=document.createElement('small');
  note.textContent=`${groups.length} coin${groups.length===1?'':'s'} ready. One payout per coin; the app pays the network fees.`;
  bar.append(button,note);
}
