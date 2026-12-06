import {claimAllButton,lamportsToSol} from './claim-all-loop.js';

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
export function claimCoinRows(document,{summary,onClaimCoin}) {
  const sol=value=>`${lamportsToSol(value)} SOL`;
  return summary.coins.map(coin=>{
    const row=document.createElement('div');row.className='referral-ledger-row';row.dataset.mint=coin.mint;
    const name=document.createElement('div');
    const link=text('a',coin.label);link.href=`/token/${encodeURIComponent(coin.mint)}`;name.append(link);
    if(coin.detail)name.append(document.createElement('br'),text('small',coin.detail));
    row.append(name,text('span',`Earned ${sol(coin.earned)}`),text('small',`Claimed ${sol(coin.paid)} · Unclaimed ${sol(coin.claimable)}`
      +(coin.pending>0n?` · Verifying ${sol(coin.pending)}`:'')));
    if(onClaimCoin&&coin.claimable>0n){
      const button=text('button',`Claim ${sol(coin.claimable)}`,'secondary-button');button.type='button';button.dataset.claimMint=coin.mint;
      button.addEventListener('click',()=>{const idle=button.textContent;button.textContent='Claiming…';
        Promise.resolve(onClaimCoin(coin.mint)).finally(()=>{if(button.isConnected)button.textContent=idle;});});
      row.append(button);
    }
    return row;
  });
}

export function renderEarningsPanel(panel,{title,summary,claimLabel,buttonId,note,onClaim,onClaimCoin}) {
  panel.replaceChildren();
  panel.hidden=summary.total.earned<=0n;
  if(panel.hidden)return;
  const sol=value=>`${lamportsToSol(value)} SOL`;
  const head=document.createElement('div');head.className='referral-ledger-row';
  const totals=document.createElement('div');
  totals.append(text('strong',`Earned ${sol(summary.total.earned)}`),document.createElement('br'),
    text('small',`Claimed ${sol(summary.total.paid)} · Unclaimed ${sol(summary.total.claimable)}`
      +(summary.total.pending>0n?` · Verifying ${sol(summary.total.pending)}`:'')));
  head.append(totals);
  // One claim at a time: while any claim runs, every other claim button in the panel waits.
  const exclusive=action=>async()=>{
    if(panel.dataset.claiming)return;
    panel.dataset.claiming='true';
    for(const button of panel.querySelectorAll('button'))button.disabled=true;
    try{await action();}finally{delete panel.dataset.claiming;for(const button of panel.querySelectorAll('button'))button.disabled=false;}
  };
  if(summary.total.claimable>0n)head.append(claimAllButton({label:claimLabel,amountLamports:summary.total.claimable,id:buttonId,onClaim:exclusive(onClaim)}));
  const list=document.createElement('div');list.className='earnings-claim-coins';
  list.append(...claimCoinRows(panel.ownerDocument,{summary,onClaimCoin:onClaimCoin&&(mint=>exclusive(()=>onClaimCoin(mint))())}));
  panel.append(text('h3',title),head,...(note?[text('p',note,'field-help')]:[]),list);
}

// Shown when the wallet session is missing or the list failed to load.
export function renderEarningsPanelNotice(panel,{title,unauthorized,onSignIn}) {
  panel.hidden=false;panel.replaceChildren(text('h3',title));
  if(!unauthorized){panel.append(text('p',`${title} are temporarily unavailable.`,'field-help'));return;}
  const button=text('button',`Sign in with wallet to see ${title.toLowerCase()}`,'secondary-button');button.type='button';
  button.addEventListener('click',async()=>{button.disabled=true;try{await onSignIn();}finally{if(button.isConnected)button.disabled=false;}});
  panel.append(button);
}
