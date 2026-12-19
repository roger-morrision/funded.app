import {claimCreatorFees,claimCreatorFeesBatch} from './claim-creator-fees.js';
import {claimAllGroups,lamportsToSol} from '../shared/claim-all-loop.js';
import {mountReceiptContinuation, checkPairedReceipts,loadPairedClaims,pairedCoins,pairedTotals,claimAllPaired,combinedClaimMessage} from '../shared/paired-claims.js';
import {publishRewardCategory,claimRows,tokenTotals} from '../rewards/overview-feed.js';
import {earningsPanel,renderEarningsPanel,renderEarningsPanelNotice} from '../shared/earnings-panel.js';
import {createClaimTogether,walletClaimSigner} from '../shared/wallet-claim.js';
import {watchClaimPayments,confirmedClaimMessage} from '../shared/claim-confirm-watch.js';
import {claimStageReporting} from '../shared/claim-stage.js';

// Creator fees stay in each coin's on-chain vault and keep adding up with every fee
// collection. The Rewards page lists them per coin with one "Claim all creator fees" button.
export function creatorClaimGroups(claims=[]) {
  const groups=new Map();
  for(const claim of claims){
    if(claim?.status!=='claimable')continue;
    const key=claim.mint;
    if(!groups.has(key))groups.set(key,{key,mint:claim.mint,items:[],amountLamports:0n});
    const group=groups.get(key);group.items.push(claim);group.amountLamports+=BigInt(claim.amountLamports||'0');
  }
  return [...groups.values()];
}

// "Dec 19, 2026, 14:05" in the viewer's own time zone.
export const claimedTimeText=ms=>new Date(ms).toLocaleString(undefined,{year:'numeric',month:'short',day:'numeric',hour:'2-digit',minute:'2-digit'});

export function summarizeCreatorFees(claims=[],coins={}) {
  const blank=()=>({earned:0n,paid:0n,claimable:0n,pending:0n});
  const total=blank(),byCoin=new Map();
  const key={paid:'paid',claimable:'claimable','verification-pending':'pending'};
  for(const claim of claims){
    const bucket=key[claim?.status];if(!bucket)continue;
    const amount=BigInt(claim.amountLamports||'0');
    if(!byCoin.has(claim.mint)){
      const meta=coins?.[claim.mint]||{};
      byCoin.set(claim.mint,{mint:claim.mint,label:meta.symbol?`$${meta.symbol}`:meta.name||`${String(claim.mint).slice(0,4)}…${String(claim.mint).slice(-4)}`,...blank()});
    }
    for(const row of [total,byCoin.get(claim.mint)]){row[bucket]+=amount;row.earned+=amount;}
    const paidAt=bucket==='paid'?Date.parse(claim.paidAt||''):NaN,coin=byCoin.get(claim.mint);
    if(Number.isFinite(paidAt)&&!(coin.lastPaidAt>=paidAt)){coin.lastPaidAt=paidAt;coin.detail=`Last claimed ${claimedTimeText(paidAt)}`;}
  }
  return {total,coins:[...byCoin.values()].sort((a,b)=>a.claimable===b.claimable?0:a.claimable>b.claimable?-1:1)};
}

export async function claimAllCreatorFees({session,load,ensureSession,assertCurrent,request,mint=null,maxSteps=60,together=null}) {
  return claimAllGroups({maxSteps,together,load:async()=>creatorClaimGroups(await load()).filter(group=>!mint||group.mint===mint),claimGroup:async(group,wrap)=>{
    const shared={session,ensureSession,assertCurrent,request:wrap?wrap(request):request};
    const proof=group.items.length>1
      ?await claimCreatorFeesBatch({...shared,mint:group.mint})
      :await claimCreatorFees({...shared,mint:group.mint,collectionSignature:group.items[0].collectionSignature,amountLamports:group.items[0].amountLamports});
    return proof.status==='finalized'?'paid':'pending';
  }});
}

// Loads and renders the creator fee panel for the signed-in wallet. Hidden when the wallet
// created no V3 coin; asks for the free wallet sign-in when the session is missing.
export async function refreshCreatorClaimPanel(appState,{document=globalThis.document}={}) {
  const creatorHost=document.querySelector('#rewards-creator');
  const panel=earningsPanel(document,'creator-claim-panel',creatorHost||document.querySelector('#x-claim-panel'));if(!panel)return;
  if(creatorHost&&panel.parentElement!==creatorHost)creatorHost.append(panel);
  const session=appState.captureWalletSession?.();
  if(!session?.address){panel.hidden=true;panel.replaceChildren();publishRewardCategory('creator',{status:'wallet'});return;}
  // Waits for the sign-in that connecting starts by itself, so the card never asks for a separate one.
  await appState.ensureReferralSession?.(session,{interactive:false})?.catch(()=>false);if(appState.isWalletSessionCurrent&&!appState.isWalletSessionCurrent(session))return;
  const load=async()=>(await appState.apiRequest(`/api/creator-claims?wallet=${encodeURIComponent(session.address)}`)).data;
  let data,listing;
  try{[data,listing]=await Promise.all([load(),loadPairedClaims(appState,session)]);}
  catch(error){
    if(!appState.isWalletSessionCurrent?.(session))return;
    const unauthorized=error?.status===401;
    publishRewardCategory('creator',{status:unauthorized?'signin':'unavailable'});
    renderEarningsPanelNotice(panel,{title:unauthorized?'Creator fees and referral bonus':'Creator fees',unauthorized,onSignIn:async()=>{
      try{if(await appState.ensureReferralSession(session,{interactive:true}))await (appState.refreshWalletClaimPanels?.()??refreshCreatorClaimPanel(appState,{document}));}
      catch(signInError){appState.showToast?.(signInError.message||'Wallet sign-in unavailable.');}}});
    return;
  }
  if(!appState.isWalletSessionCurrent?.(session)||data?.wallet!==session.address)return;
  const summary=summarizeCreatorFees(data.claims,data.coins);
  renderClaimPanel(listing);
  publishRewardCategory('creator',{status:'ready',rows:claimRows(data.claims,data.coins),tokens:tokenTotals(pairedCoins(listing,'creator'),pairedTotals)});

  function renderClaimPanel(paired) {
    renderEarningsPanel(panel,{onRefresh:()=>refreshCreatorClaimPanel(appState,{document}),title:'Creator fees',summary,paired:pairedCoins(paired,'creator'),protectAmounts:true,
      claimLabel:'Claim all creator fees',buttonId:'creator-claim-all',
      note:'Your creator share stays in each coin’s on-chain vault and keeps adding up with every fee collection. Claim any time.',
      onCheckReceipt:async mint=>{
        await checkPairedReceipts({appState,session,data:paired,kind:'creator',mint});
        await refreshCreatorClaimPanel(appState,{document});
      },
      onClaimCoin:mint=>claim(mint,paired),onClaim:()=>claim(null,paired)});
    mountReceiptContinuation(panel,{appState,session,kind:'creator',data:paired,refresh:renderClaimPanel});
  }
  // Claims SOL coins and pair-token coins (one coin when mint is given, else every coin).
  async function claim(mint,paired){
      try{
        // Report the approved payout as paid once Solana confirms it; the server's answer follows.
        const onSigned=(results,preparedList)=>{void watchClaimPayments(appState,session,{results,preparedList,
          onConfirmed:paid=>appState.showToast(confirmedClaimMessage(paid,lamportsToSol,'creator fees'))});};
        const stages=claimStageReporting(appState,{onSigned});
        const together=createClaimTogether(walletClaimSigner(appState,session,stages.signer),2);
        const shared={session,mint,together,ensureSession:stages.ensureSession,assertCurrent:s=>appState.assertWalletSessionCurrent(s),
          request:(...args)=>appState.apiRequest(...args)};
        const [outcome,tokens]=await Promise.all([claimAllCreatorFees({...shared,load:async()=>(await load())?.claims||[]}),
          claimAllPaired({...shared,appState,kind:'creator',load:()=>loadPairedClaims(appState,session,{fresh:true})})]);
        appState.showToast(combinedClaimMessage(outcome,tokens,lamportsToSol,'creator fees'));
      }catch(error){appState.showToast(error.message||'Creator fee claim unavailable.');}
      await refreshCreatorClaimPanel(appState,{document});
  }
}
