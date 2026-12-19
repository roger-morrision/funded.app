import {claimXRewardsBatch} from './claim-x-reward.js';
import {claimAllGroups,claimAllButton,lamportsToSol} from '../shared/claim-all-loop.js';
import {claimCoinRows} from '../shared/earnings-panel.js';
import {mountReceiptContinuation, checkPairedReceipts,loadPairedClaims,pairedCoins,pairedTotals,claimAllPaired,combinedClaimMessage} from '../shared/paired-claims.js';
import {claimStageReporting} from '../shared/claim-stage.js';
import {createClaimTogether,walletClaimSigner,unusableXWalletApproval,UNUSABLE_X_WALLET_APPROVAL_MESSAGE} from '../shared/wallet-claim.js';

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

export async function claimAllXRewards({session,load,ensureSession,assertCurrent,request,maxSteps=60,together=null}) {
  const receipts=[],paidMints=new Set(),pendingFees=new Map();let blocked=0;
  const result=await claimAllGroups({maxSteps,together,load:async()=>xClaimGroups(await load()).filter(group=>!paidMints.has(group.mint)),claimGroup:async(group,wrap)=>{
    try{
      const proof=await claimXRewardsBatch({session,mint:group.mint,ensureSession,assertCurrent,request:wrap?wrap(request):request});
      if(proof.status!=='paid')return'pending';
      group.amountLamports=BigInt(proof.amountLamports);paidMints.add(group.mint);receipts.push(proof);return'paid';
    }catch(error){if(error.originalOnly===true||['X_WALLET_CLAIM_PENDING','X_WALLET_APPROVAL_STOPPED','WALLET_CLAIM_PENDING'].includes(error.code)){if(unusableXWalletApproval(error,{mint:group.mint,wallet:session.address}))blocked++;if(/^(0|[1-9]\d*)$/.test(String(error.knownUserNetworkFeesLamports)))pendingFees.set(group.mint,{fee:BigInt(error.knownUserNetworkFeesLamports),complete:error.userFeeCoverage==='complete-retained-originals'});return'pending';}throw error;}
  }});
  if(blocked){result.blocked=blocked;result.pending-=blocked;}
  if(!receipts.length&&!pendingFees.size)return result;
  const known=receipts.filter(r=>/^[0-9]+$/.test(String(r.payment.walletNetworkFeesLamports))),complete=blocked===0&&receipts.every(r=>r.payment.feeCoverage==='complete-retained-originals'&&/^-?[0-9]+$/.test(String(r.payment.netClaimLamports)));
  return{...result,walletFeeSummary:{grossLamports:String(result.paidLamports),knownNetworkFeesLamports:known.length?String(known.reduce((n,r)=>n+BigInt(r.payment.walletNetworkFeesLamports),0n)):null,
    complete:complete&&pendingFees.size===0,netLamports:complete&&pendingFees.size===0?String(receipts.reduce((n,r)=>n+BigInt(r.payment.netClaimLamports),0n)):null,
    pendingNetworkFeesLamports:pendingFees.size?String([...pendingFees.values()].reduce((n,v)=>n+v.fee,0n)):null,pendingFeeCoverage:[...pendingFees.values()].every(v=>v.complete)?'complete-retained-originals':'partial-lower-bound'}};
}
const signedSol=value=>{const n=BigInt(value);return(n<0n?'-':'')+lamportsToSol(String(n<0n?-n:n));};
export function xWalletFeeMessage(summary){
  if(!summary)return'';
  const pending=summary.pendingNetworkFeesLamports!==null&&summary.pendingNetworkFeesLamports!==undefined?` Known verified receiving-wallet network fees already spent on pending claims${summary.pendingFeeCoverage==='partial-lower-bound'?' (partial lower bound)':''}: ${signedSol(summary.pendingNetworkFeesLamports)} SOL. Their final reward and remaining costs are unverified.`:'';
  const gross=`SOL rewards shown are gross (${signedSol(summary.grossLamports)} SOL).`;
  if(summary.knownNetworkFeesLamports===null)return`${gross} Historical network-fee totals remain unavailable.${pending}`;
  const fees=`${summary.complete?'Your network fees':'Known receiving-wallet network fees'}: ${signedSol(summary.knownNetworkFeesLamports)} SOL.`;
  return`${gross} ${fees} ${summary.complete?`Net after these fees: ${signedSol(summary.netLamports)} SOL.`:'A full net amount is unavailable while fee coverage or pending claims remain unresolved.'}${pending}`;
}

// Renders (or clears) the "Claim all X rewards" bar above the Rewards list. `paired` is the
// pair-token listing: those coins' X rewards (in their own token) are listed in the bar with
// their own claim buttons, and "Claim all" pays them after the SOL coins.
export function renderXClaimAll(appState,claims,{document=globalThis.document,paired=null}={}) {
  const list=document.querySelector('#sol-claim-list');
  let bar=document.querySelector('#x-claim-all-bar');
  if(!list||!Array.isArray(claims)){
    if(bar){bar.replaceChildren();bar.hidden=true;}
    return;
  }
  if(!bar){bar=document.createElement('div');bar.id='x-claim-all-bar';bar.className='x-claim-all-bar';list.before(bar);}
  if(bar.dataset.claiming)return;
  bar.replaceChildren();
  const groups=xClaimGroups(claims),tokens=pairedCoins(paired,'x');
  const total=groups.reduce((sum,group)=>sum+group.amountLamports,0n);
  const amountText=[...(total>0n?[`${lamportsToSol(total)} SOL`]:[]),...pairedTotals(tokens,'claimable')].join(' + ');
  bar.hidden=!amountText&&!tokens.length&&!paired?.discovery?.incomplete;
  if(bar.hidden)return;
  const session=appState.captureWalletSession?.();
  const xConnected=document.querySelector('#x-sign-in')?.dataset.connected==='true';
  const ready=xConnected&&Boolean(session?.address);
  // One claim at a time: while any claim runs, the other buttons in the bar wait.
  const exclusive=action=>async()=>{
    if(bar.dataset.claiming)return;
    bar.dataset.claiming='true';
    for(const button of bar.querySelectorAll('button'))button.disabled=true;
    try{await action();}finally{delete bar.dataset.claiming;for(const button of bar.querySelectorAll('button'))button.disabled=!ready;}
    await appState.refreshXClaims();
  };
  const claim=async mint=>{
    const current=appState.captureWalletSession?.();
    if(!current?.address){appState.showToast('Connect the wallet that should receive your X rewards.');return;}
    try{
      // Each required X phase is separately visible to the wallet. Signed
      // originals remain pending until their exact receipts are verified.
      const stages=claimStageReporting(appState,{interactive:true});
      const together=createClaimTogether(walletClaimSigner(appState,current,stages.signer),mint?1:2);
      const shared={session:current,together,ensureSession:stages.ensureSession,
        assertCurrent:s=>appState.assertWalletSessionCurrent(s),request:(...args)=>appState.apiRequest(...args)};
      // A pair-token coin's own button pays only that coin; "Claim all" pays SOL and pair-token coins.
      const [outcome,pairedOutcome]=await Promise.all([
        mint?null:claimAllXRewards({...shared,load:async()=>(await appState.apiRequest('/api/x-fee/claims')).data?.claims||[]}),
        claimAllPaired({...shared,kind:'x',mint,load:()=>loadPairedClaims(appState,current,{fresh:true})})]);
      const message=outcome?.blocked&&!outcome.pending&&!outcome.paidCoins&&!outcome.failures.length&&!pairedOutcome?.pending&&!pairedOutcome?.paidCoins&&!pairedOutcome?.failures?.length?'':combinedClaimMessage(outcome,pairedOutcome,lamportsToSol,'X rewards');
      appState.showToast([message,outcome?.blocked?`${outcome.blocked} claim${outcome.blocked===1?'':'s'} blocked. ${UNUSABLE_X_WALLET_APPROVAL_MESSAGE}`:'',xWalletFeeMessage(outcome?.walletFeeSummary)].filter(Boolean).join(' '));
    }catch(error){appState.showToast(error.message||'X reward claim unavailable.');}
  };
  const children=[];
  if(amountText){
    const button=claimAllButton({label:'Claim all X rewards',amountText,id:'x-claim-all',onClaim:exclusive(()=>claim(null))});
    button.disabled=!ready;
    if(!ready)button.title='Sign in with X and connect your receiving wallet first.';
    const count=groups.length+tokens.filter(coin=>coin.claimable>0n).length;
    const note=document.createElement('small');
    note.textContent=`${count} coin${count===1?'':'s'} ready. SOL amounts are gross. Your receiving wallet reviews each required setup, funding and payout transaction and pays its network fee. Account rent remains app-funded. Check any pending original before approving again.`;
    children.push(button,note);
  }
  if(tokens.length){
    const rows=document.createElement('div');rows.className='earnings-claim-coins x-paired-claim-coins';
    rows.append(...claimCoinRows(document,{summary:{coins:tokens},
      onCheckReceipt:ready?(mint=>exclusive(()=>checkPairedReceipts({appState,session,data:paired,kind:'x',mint}))()):null,
      onClaimCoin:ready?(mint=>exclusive(()=>claim(mint))()):null}));
    children.push(rows);
  }
  bar.append(...children);
  if(ready)mountReceiptContinuation(bar,{appState,session,data:paired,refresh:next=>renderXClaimAll(appState,claims,{document,paired:next})});
}

// Shows the SOL bar at once, then adds pair-token X rewards when their listing arrives.
const refreshes=new WeakMap();
export async function refreshXClaimAll(appState,claims,{document=globalThis.document}={}) {
  const refresh={};refreshes.set(document,refresh);
  renderXClaimAll(appState,claims,{document});
  const session=appState.captureWalletSession?.();
  if(!session?.address||!Array.isArray(claims))return;
  const paired=await loadPairedClaims(appState,session,{fresh:true});
  if(refreshes.get(document)!==refresh||document.querySelector('#x-sign-in')?.dataset.connected!=='true'
    ||!paired||!appState.isWalletSessionCurrent?.(session))return;
  renderXClaimAll(appState,claims,{document,paired});
}
