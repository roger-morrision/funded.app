import {claimReferralReward,claimReferralRewardsBatch} from './claim-reward.js';
import {claimAllGroups,claimAllMessage as sharedClaimAllMessage,lamportsToSol} from '../shared/claim-all-loop.js';
import {earningsPanel,renderEarningsPanel,renderEarningsPanelNotice,claimCoinRows} from '../shared/earnings-panel.js';
import {loadPairedClaims,pairedCoins,pairedTotals,claimAllPaired,combinedClaimMessage} from '../shared/paired-claims.js';
import {createClaimTogether,walletClaimSigner} from '../shared/wallet-claim.js';

// Referral rewards stay in each coin's on-chain referral vault until claimed. They never
// expire: every new fee collection adds to the unclaimed balance, and the referrer can
// claim any time (daily, weekly, monthly) and come back later for whatever is new.
const STATUS_KEY={paid:'paid',claimable:'claimable','verification-pending':'pending'};
const empty=()=>({earned:0n,paid:0n,claimable:0n,pending:0n});
const add=(bucket,key,amount)=>{bucket[key]+=amount;bucket.earned+=amount;};

export function summarizeReferralEarnings(claims=[],coins={}) {
  const total=empty(),levels={1:empty(),2:empty(),3:empty()},byCoin=new Map();
  for(const claim of claims){
    const key=STATUS_KEY[claim?.status];
    if(!key||!levels[claim.level])continue;
    const amount=BigInt(claim.amountLamports||'0');
    if(!byCoin.has(claim.mint)){
      const meta=coins?.[claim.mint]||{};
      const label=meta.symbol?`$${meta.symbol}`:meta.name||`${String(claim.mint).slice(0,4)}…${String(claim.mint).slice(-4)}`;
      byCoin.set(claim.mint,{mint:claim.mint,label,...empty(),levels:{1:empty(),2:empty(),3:empty()}});
    }
    const coin=byCoin.get(claim.mint);
    for(const bucket of [total,levels[claim.level],coin,coin.levels[claim.level]])add(bucket,key,amount);
  }
  const ordered=[...byCoin.values()].sort((a,b)=>a.earned===b.earned?0:a.earned>b.earned?-1:1);
  return {total,levels,coins:ordered};
}

// Claims every unclaimed reward, coin by coin and level by level: one transaction per
// coin and level. A coin whose payout is still being verified, or fails, is skipped so
// the rest are still paid; it can be checked again later.
export function referralClaimGroups(claims=[]) {
  const groups=new Map();
  for(const claim of claims){
    if(claim?.status!=='claimable')continue;
    const key=`${claim.mint}:${claim.level}`;
    if(!groups.has(key))groups.set(key,{key,mint:claim.mint,level:claim.level,items:[],amountLamports:0n});
    const group=groups.get(key);group.items.push(claim);group.amountLamports+=BigInt(claim.amountLamports||'0');
  }
  return [...groups.values()];
}

export async function claimAllReferralRewards({session,load,ensureSession,assertCurrent,request,mint=null,maxSteps=60,together=null}) {
  return claimAllGroups({maxSteps,together,load:async()=>referralClaimGroups(await load()).filter(group=>!mint||group.mint===mint),claimGroup:async(group,wrap)=>{
    const shared={session,ensureSession,assertCurrent,request:wrap?wrap(request):request};
    const proof=group.items.length>1
      ?await claimReferralRewardsBatch({...shared,mint:group.mint,level:group.level})
      :await claimReferralReward({...shared,claim:group.items[0]});
    return proof.status==='finalized'?'paid':'pending';
  }});
}

export const claimAllMessage=(result,format)=>sharedClaimAllMessage(result,format,'referral rewards');

// The same referral totals and "Claim all" on the Rewards page, next to X rewards and creator fees.
export async function refreshReferralClaimPanel(appState,{document=globalThis.document}={}) {
  const panel=earningsPanel(document,'referral-claim-panel',document.querySelector('#creator-claim-panel')||document.querySelector('#x-claim-panel'));
  if(!panel)return;
  const session=appState.captureWalletSession?.();
  if(!session?.address){panel.hidden=true;panel.replaceChildren();return;}
  const load=async()=>(await appState.apiRequest(`/api/referral-claims?wallet=${encodeURIComponent(session.address)}`)).data;
  let data,paired;
  try{[data,paired]=await Promise.all([load(),loadPairedClaims(appState,session)]);}
  catch(error){
    if(!appState.isWalletSessionCurrent?.(session))return;
    // Signed out: the creator fee panel shows the one sign-in button; this panel fills in after it.
    if(error?.status===401){panel.hidden=true;panel.replaceChildren();return;}
    renderEarningsPanelNotice(panel,{title:'Referral bonus',unauthorized:false});
    return;
  }
  if(!appState.isWalletSessionCurrent?.(session)||data?.wallet!==session.address)return;
  const summary=summarizeReferralEarnings(data.claims,data.coins);
  const sol=value=>`${lamportsToSol(value)} SOL`;
  for(const coin of summary.coins)coin.detail=[1,2,3].filter(level=>coin.levels[level].earned>0n)
    .map(level=>`L${level} ${sol(coin.levels[level].earned)}`).join(' · ');
  renderEarningsPanel(panel,{title:'Referral bonus',summary,paired:pairedCoins(paired,'referral'),claimLabel:'Claim all referral bonus',buttonId:'referral-panel-claim-all',
    note:'Referral rewards stay in each coin’s on-chain vault, never expire and keep adding up. Claim any time.',
    onClaimCoin:mint=>claim(mint),onClaim:()=>claim(null)});
  async function claim(mint){
    await claimReferralsEverywhere({appState,session,mint,format:lamportsToSol,loadSol:async()=>(await load())?.claims||[]});
    await refreshReferralClaimPanel(appState,{document});
  }
}

// Claims one coin (mint) or every coin (null), SOL and pair-token coins at once; one toast.
// The wallet approves (and pays the network fee for) every claim transaction in one step.
export async function claimReferralsEverywhere({appState,session,mint,format,loadSol}) {
  try{
    const together=createClaimTogether(walletClaimSigner(appState,session),2);
    const shared={session,mint,together,ensureSession:s=>appState.walletSignIn.ensure(s),assertCurrent:s=>appState.assertWalletSessionCurrent(s),request:(...args)=>appState.apiRequest(...args)};
    const [outcome,tokens]=await Promise.all([claimAllReferralRewards({...shared,load:loadSol}),
      claimAllPaired({...shared,kind:'referral',load:()=>loadPairedClaims(appState,session,{fresh:true})})]);
    appState.showToast(combinedClaimMessage(outcome,tokens,format,'referral rewards'));
  }catch(error){appState.showToast(error.message||'Referral claim unavailable.');}
}

const cell=(tag,text,className)=>{const node=document.createElement(tag);node.textContent=text;if(className)node.className=className;return node;};

// Totals, a per-level split, a per-coin breakdown and one "Claim all" button.
// `paired` lists pair-token coins (amounts in their own token), shown and claimed with the SOL ones.
export function renderReferralEarnings(panel,summary,{format,onClaimAll,onClaimCoin,paired=[]}) {
  if(!panel)return;
  panel.replaceChildren();
  const sol=value=>`${format(value.toString())} SOL`;
  panel.hidden=summary.total.earned<=0n&&!paired.length;
  if(panel.hidden)return;
  const amounts=field=>[...(summary.total[field]>0n?[sol(summary.total[field])]:[]),...pairedTotals(paired,field)].join(' + ')||'0 SOL';
  const head=document.createElement('div');head.className='referral-ledger-row';
  const totals=document.createElement('div');
  const pending=amounts('pending');
  totals.append(cell('strong',`Total earned ${amounts('earned')}`),document.createElement('br'),
    cell('small',`Claimed ${amounts('paid')} · Unclaimed ${amounts('claimable')}`
      +(pending!=='0 SOL'?` · Verifying ${pending}`:'')));
  const actions=document.createElement('div');actions.className='referral-receipt-actions';
  if(amounts('claimable')!=='0 SOL'){
    const idle=`Claim all (${amounts('claimable')})`;
    const button=cell('button',idle,'primary-button');button.type='button';button.id='referral-claim-all';
    button.addEventListener('click',async()=>{
      if(panel.dataset.claiming)return;
      panel.dataset.claiming='true';
      for(const other of panel.querySelectorAll('button'))other.disabled=true;
      button.textContent='Claiming rewards…';
      try{await onClaimAll();}finally{
        delete panel.dataset.claiming;
        for(const other of panel.querySelectorAll('button'))other.disabled=false;
        if(button.isConnected)button.textContent=idle;
      }
    });
    actions.append(button);
  }
  head.append(totals,actions);
  const hint=cell('p','Rewards never expire. New fee collections keep adding to your unclaimed balance; claim any time and come back later for anything new.','field-help');
  const levels=document.createElement('div');levels.className='referral-earnings-levels';
  for(const level of [1,2,3]){
    const row=summary.levels[level];if(row.earned<=0n)continue;
    const line=document.createElement('div');line.className='referral-ledger-row';
    line.append(cell('strong',`Level ${level}`),cell('span',`Earned ${sol(row.earned)}`),cell('small',`Unclaimed ${sol(row.claimable)}`));
    levels.append(line);
  }
  const coins=document.createElement('div');coins.className='referral-earnings-coins';
  for(const coin of summary.coins)coin.detail=[1,2,3].filter(level=>coin.levels[level].earned>0n)
    .map(level=>`L${level} ${sol(coin.levels[level].earned)}`).join(' · ');
  // Each coin can be claimed on its own (all its levels), or all coins at once above.
  const claimCoin=onClaimCoin&&(async mint=>{
    if(panel.dataset.claiming)return;
    panel.dataset.claiming='true';
    for(const button of panel.querySelectorAll('button'))button.disabled=true;
    try{await onClaimCoin(mint);}finally{delete panel.dataset.claiming;for(const button of panel.querySelectorAll('button'))button.disabled=false;}
  });
  coins.append(...claimCoinRows(document,{summary:{coins:[...summary.coins,...paired]},onClaimCoin:claimCoin}));
  panel.append(head,hint,cell('h4','By level'),levels,cell('h4','By coin'),coins);
}
