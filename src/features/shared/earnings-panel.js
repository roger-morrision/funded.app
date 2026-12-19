import {trackClaimStage} from './claim-stage.js';
import {claimAllButton,lamportsToSol,assetAmountGroups,labelledAssetAmounts} from './claim-all-loop.js';
import {pairedTotals as pairedTokenTotals} from './paired-claims.js';
import {loadTokenArtwork} from './token-artwork.js';

const text=(tag,value,className)=>{const node=document.createElement(tag);node.textContent=value;if(className)node.className=className;return node;};

// A Rewards page panel: totals, one "Claim all" button and a per-coin breakdown.
export function earningsPanel(document,id,anchor) {
  let panel=document.querySelector(`#${id}`);
  if(panel)return panel;
  if(!anchor)return null;
  panel=document.createElement('div');panel.id=id;panel.className='panel action-panel earnings-claim-panel';
  panel.setAttribute('aria-live','polite');anchor.after(panel);
  return panel;
}

// One row per coin: earned, claimed and unclaimed, with its own claim button when something
// is unclaimed. The coin's claim pays all of its unclaimed collections (and levels) at once.
export function claimCoinRows(document,{summary,onClaimCoin,onCheckReceipt,protectAmounts=false}) {
  return summary.coins.map(coin=>{
    // SOL coins show SOL; pair-token coins carry their own token format.
    const sol=coin.format||(value=>`${lamportsToSol(value)} SOL`);
    const row=document.createElement('div');row.className='referral-ledger-row';row.dataset.mint=coin.mint;
    if(protectAmounts)row.classList.add('payout-coin-row');
    const identity=document.createElement('div');identity.className='earnings-token-identity';
    const logo=document.createElement('span');logo.className='earnings-token-logo';logo.setAttribute('aria-hidden','true');
    logo.textContent=String(coin.label||'Token').replace(/^\$/,'').trim().slice(0,1).toUpperCase()||'?';
    const name=document.createElement('div');name.className='earnings-token-name';
    const link=text('a',coin.label);link.href=`/token/${encodeURIComponent(coin.mint)}`;name.append(link);
    if(coin.detail)name.append(document.createElement('br'),text('small',coin.detail));
    identity.append(logo,name);loadTokenArtwork(logo,coin.mint,coin.imageUri);
    if(protectAmounts){
      const status=document.createElement('small');status.className='payout-coin-status';
      status.append(labelledAssetAmounts(document,'span','Claimed',[sol(coin.paid)]),labelledAssetAmounts(document,'span','Unclaimed',[sol(coin.claimable)]));
      if(coin.pending>0n)status.append(labelledAssetAmounts(document,'span','Claim in progress',[sol(coin.pending)]));
      row.append(identity,labelledAssetAmounts(document,'span','Earned',[sol(coin.earned)]),status);
    }else row.append(identity,text('span',`Earned ${sol(coin.earned)}`),text('small',`Claimed ${sol(coin.paid)} · Unclaimed ${sol(coin.claimable)}`
      +(coin.pending>0n?` · Claim in progress ${sol(coin.pending)}`:'')));
    if(coin.pending>0n)row.dataset.claimInProgress='true';
    if(coin.checkReceipt&&onCheckReceipt){
      const button=text('button','Check receipt','secondary-button');button.type='button';
      button.addEventListener('click',async()=>{
        button.disabled=true;button.textContent='Checking…';
        try{await onCheckReceipt(coin.mint);}finally{if(button.isConnected){button.disabled=false;button.textContent='Check receipt';}}
      });
      row.append(button);
    }else if(!coin.checkReceipt&&!coin.receiptPending&&onClaimCoin&&coin.claimable>0n){
      const button=text('button',`Claim ${sol(coin.claimable)}`,'secondary-button');button.type='button';button.dataset.claimMint=coin.mint;
      const render=()=>{button.textContent=`Claim ${sol(coin.claimable)}`;if(protectAmounts){button.classList.add('payout-amount-button');button.replaceChildren(document.createTextNode('Claim '),assetAmountGroups(document,[sol(coin.claimable)]));}};
      render();button.addEventListener('click',()=>{const stopStage=trackClaimStage(button);
        Promise.resolve(onClaimCoin(coin.mint)).finally(()=>{stopStage();if(button.isConnected)render();});});
      row.append(button);
    }
    return row;
  });
}

// `paired` lists pair-token coins (amounts in their own token) shown and claimed with the SOL ones.
// While a claim is in progress the panel checks again by itself, so nobody needs to click
// Claim a second time: the wallet's approval is already being sent and confirmed.
const PROGRESS_REFRESH_MS=8000;
export function renderEarningsPanel(panel,{title,summary,claimLabel,buttonId,note,onClaim,onClaimCoin,onCheckReceipt,onRefresh,paired=[],protectAmounts=false,breakdown=[]}) {
  clearTimeout(panel.claimProgressTimer);
  panel.replaceChildren();
  panel.hidden=summary.total.earned<=0n&&!paired.length;
  if(panel.hidden)return;
  const amounts=(lamports,field)=>[...(lamports>0n?[`${lamportsToSol(lamports)} SOL`]:[]),...pairedTokenTotals(paired,field)].join(' + ')||'0';
  const head=document.createElement('div');head.className='referral-ledger-row';
  const totals=document.createElement('div');
  const pending=amounts(summary.total.pending,'pending');
  const parts=field=>[...(summary.total[field]>0n?[`${lamportsToSol(summary.total[field])} SOL`]:[]),...pairedTokenTotals(paired,field)];
  if(protectAmounts){
    head.classList.add('payout-summary-row');totals.className='payout-summary-totals';
    totals.append(labelledAssetAmounts(document,'strong','Earned',parts('earned')),labelledAssetAmounts(document,'small','Claimed',parts('paid').length?parts('paid'):['0 SOL']),
      labelledAssetAmounts(document,'small','Unclaimed',parts('claimable').length?parts('claimable'):['0 SOL']));
    if(parts('pending').length)totals.append(labelledAssetAmounts(document,'small','Claim in progress',parts('pending')));
  }else totals.append(text('strong',`Earned ${amounts(summary.total.earned,'earned')}`),document.createElement('br'),
    text('small',`Claimed ${amounts(summary.total.paid,'paid')} · Unclaimed ${amounts(summary.total.claimable,'claimable')}`
      +(pending!=='0'?` · Claim in progress ${pending}`:'')));
  // Optional per-source lines, e.g. referral earnings from coin creators and from trading fees.
  for(const row of breakdown){
    const line=labelledAssetAmounts(document,'small',row.label,row.earned);line.dataset.earningsSource=row.key;
    totals.append(document.createElement('br'),line);
  }
  head.append(totals);
  // One claim at a time: while any claim runs, every other claim button in the panel waits.
  const exclusive=action=>async()=>{
    if(panel.dataset.claiming)return;
    panel.dataset.claiming='true';
    for(const button of panel.querySelectorAll('button'))button.disabled=true;
    try{await action();}finally{delete panel.dataset.claiming;for(const button of panel.querySelectorAll('button'))button.disabled=false;}
  };
  const unclaimed=amounts(summary.total.claimable,'claimable');
  if(unclaimed!=='0')head.append(claimAllButton({label:claimLabel,amountText:unclaimed,amountParts:protectAmounts?parts('claimable'):null,id:buttonId,onClaim:exclusive(onClaim)}));
  const list=document.createElement('div');list.className='earnings-claim-coins';
  list.append(...claimCoinRows(panel.ownerDocument,{summary:{coins:[...summary.coins,...paired]},protectAmounts,
    onCheckReceipt:onCheckReceipt&&(mint=>exclusive(()=>onCheckReceipt(mint))()),onClaimCoin:onClaimCoin&&(mint=>exclusive(()=>onClaimCoin(mint))())}));
  const progress=pending!=='0'?[text('p','Your claim is being sent and confirmed. This updates by itself; no need to claim again.','field-help claim-progress-note')]:[];
  panel.append(text('h3',title),head,...progress,...(note?[text('p',note,'field-help')]:[]),list);
  if(progress.length&&typeof onRefresh==='function'){
    const timer=setTimeout(()=>{
      if(panel.claimProgressTimer!==timer||!panel.isConnected||panel.dataset.claiming)return;
      Promise.resolve(onRefresh()).catch(()=>{});
    },PROGRESS_REFRESH_MS);
    panel.claimProgressTimer=timer;
  }
}

// Shown when the wallet session is missing or the list failed to load.
export function renderEarningsPanelNotice(panel,{title,unauthorized,onSignIn}) {
  panel.hidden=false;panel.replaceChildren(text('h3',title));
  if(!unauthorized){panel.append(text('p',`${title} are temporarily unavailable.`,'field-help'));return;}
  const button=text('button',`Sign in with wallet to see ${title.toLowerCase()}`,'secondary-button');button.type='button';
  button.addEventListener('click',async()=>{button.disabled=true;try{await onSignIn();}finally{if(button.isConnected)button.disabled=false;}});
  panel.append(button);
}
