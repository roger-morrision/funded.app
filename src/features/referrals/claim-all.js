import {claimReferralReward,claimReferralRewardsBatch} from './claim-reward.js';
import {claimAllGroups,claimAllMessage as sharedClaimAllMessage,lamportsToSol,assetAmountGroups,labelledAssetAmounts} from '../shared/claim-all-loop.js';
import {earningsPanel,renderEarningsPanel,renderEarningsPanelNotice,claimCoinRows} from '../shared/earnings-panel.js';
import {mountReceiptContinuation, checkPairedReceipts,loadPairedClaims,pairedCoins,pairedTotals,claimAllPaired,combinedClaimMessage} from '../shared/paired-claims.js';
import {createClaimTogether,walletClaimSigner} from '../shared/wallet-claim.js';
import {watchClaimPayments,confirmedClaimMessage} from '../shared/claim-confirm-watch.js';
import {claimStageReporting,trackClaimStage} from '../shared/claim-stage.js';
import {loadTradeReferralClaims,tradeReferralSolClaims,tradeReferralPairedCoins,applyTradeReferralMetricRoles} from '../fees/trade-referrals-client.js';
import {publishRewardCategory,claimRows,tokenTotals} from '../rewards/overview-feed.js';
import {adoptReferralMinimum,belowReferralClaimMinimum,referralMinimumMessage,referralMinimumSol} from '../../../referral-claim-minimum.js';

// Referral rewards stay in each coin's on-chain referral vault until claimed. They never
// expire: every new fee collection adds to the unclaimed balance, and the referrer can
// claim any time (daily, weekly, monthly) and come back later for whatever is new.
const STATUS_KEY={paid:'paid',claimable:'claimable','verification-pending':'pending'};
const empty=()=>({earned:0n,paid:0n,claimable:0n,pending:0n});
const add=(bucket,key,amount)=>{bucket[key]+=amount;bucket.earned+=amount;};
const tradeClaimKey=row=>`trade:${row.quoteId}:${row.level}`;

// The list endpoint reconciles originals with read-only chain checks. Keep
// any such identity out of this click's claim requests, even if it changes status.
async function refreshPendingTradeClaims(appState,session,mint=null) {
  const load=async()=>{
    appState.assertWalletSessionCurrent(session);
    const data=await loadTradeReferralClaims(appState,session,{signal:AbortSignal.timeout(5000)});
    appState.assertWalletSessionCurrent(session);
    return data;
  };
  let data=await load();
  const isPending=row=>row.status==='verification-pending'&&(!mint||row.mint===mint);
  const pending=new Set(data.claims.filter(isPending).map(tradeClaimKey));
  if(pending.size){
    await new Promise(resolve=>setTimeout(resolve,500));
    // A failed follow-up leaves the last list visible until a later refresh.
    try{data=await load();}catch{appState.assertWalletSessionCurrent(session);}
    for(const row of data.claims.filter(isPending))pending.add(tradeClaimKey(row));
  }
  return {data,pending};
}

export function summarizeReferralEarnings(claims=[],coins={}) {
  const total=empty(),levels={1:empty(),2:empty(),3:empty()},sources={creator:empty(),trading:empty()},byCoin=new Map();
  for(const claim of claims){
    if(claim.source==='app-trade-fee'&&claim.quoteMint!=='So11111111111111111111111111111111111111112')continue;
    const key=STATUS_KEY[claim?.status];
    if(!key||!levels[claim.level])continue;
    const amount=BigInt(claim.amountLamports||'0');
    if(!byCoin.has(claim.mint)){
      const meta=coins?.[claim.mint]||{};
      const label=meta.symbol?`$${meta.symbol}`:meta.name||`${String(claim.mint).slice(0,4)}…${String(claim.mint).slice(-4)}`;
      const split=()=>({1:empty(),2:empty(),3:empty()});
      byCoin.set(claim.mint,{mint:claim.mint,label,...empty(),levels:split(),sources:{creator:split(),trading:split()}});
    }
    const coin=byCoin.get(claim.mint),source=claim.source==='app-trade-fee'?'trading':'creator';
    for(const bucket of [total,levels[claim.level],sources[source],coin,coin.levels[claim.level],coin.sources[source][claim.level]])add(bucket,key,amount);
  }
  const ordered=[...byCoin.values()].sort((a,b)=>a.earned===b.earned?0:a.earned>b.earned?-1:1);
  return {total,levels,sources,coins:ordered};
}

// Referral earnings come from two places: coin creators' fees (kind 'referral') and
// trading fees (kind 'trade-referral'); pair-token coins carry their own kind.
const SOURCES=[['creator','From coin creators','referral'],['trading','From trading fees','trade-referral']];
export function referralSourceBreakdown(summary,paired,sol) {
  return SOURCES.map(([key,label,kind])=>{
    const row=summary.sources[key],tokens=paired.filter(coin=>coin.kind===kind);
    const parts=field=>[...(row[field]>0n?[sol(row[field])]:[]),...pairedTotals(tokens,field)];
    return {key,label,earned:parts('earned'),claimable:parts('claimable')};
  }).filter(row=>row.earned.length);
}

// "Creator fees: L1 … · Trading fees: L1 …" under each coin.
export const coinSourceDetail=(coin,sol)=>SOURCES.map(([key])=>{
  const levels=[1,2,3].filter(level=>coin.sources[key][level].earned>0n).map(level=>`L${level} ${sol(coin.sources[key][level].earned)}`);
  return levels.length?`${key==='creator'?'Creator fees':'Trading fees'}: ${levels.join(' · ')}`:'';
}).filter(Boolean).join(' — ');

// Claims every unclaimed reward, coin by coin and level by level: one transaction per
// coin and level. A coin whose payout is still being verified, or fails, is skipped so
// the rest are still paid; it can be checked again later.
export function referralClaimGroups(claims=[]) {
  const groups=new Map();
  for(const claim of claims){
    if(claim?.status!=='claimable')continue;
    if(claim.source==='app-trade-fee'&&claim.quoteMint!=='So11111111111111111111111111111111111111112')continue;
    const key=claim.source==='app-trade-fee'?tradeClaimKey(claim):`${claim.mint}:${claim.level}`;
    if(!groups.has(key))groups.set(key,{key,mint:claim.mint,level:claim.level,items:[],amountLamports:0n});
    const group=groups.get(key);group.items.push(claim);group.amountLamports+=BigInt(claim.amountLamports||'0');
  }
  return [...groups.values()];
}

// Creator-fee referral groups whose coin-and-level total is under the claim minimum keep adding up.
export const minimumBoundGroup=group=>group.items[0]?.source!=='app-trade-fee'&&belowReferralClaimMinimum(group.amountLamports);

export async function claimAllReferralRewards({session,load,ensureSession,assertCurrent,request,mint=null,maxSteps=60,together=null}) {
  let accruing=0;
  const outcome=await claimAllGroups({maxSteps,together,load:async()=>{
    const groups=referralClaimGroups(await load()).filter(group=>!mint||group.mint===mint);
    accruing=groups.filter(minimumBoundGroup).length;
    return groups.filter(group=>!minimumBoundGroup(group));
  },claimGroup:async(group,wrap)=>{
    const shared={session,ensureSession,assertCurrent,request:wrap?wrap(request):request};
    const proof=group.items.length>1
      ?await claimReferralRewardsBatch({...shared,mint:group.mint,level:group.level})
      :await claimReferralReward({...shared,claim:group.items[0]});
    return proof.status==='finalized'?'paid':'pending';
  }});
  return {...outcome,accruing};
}

export const claimAllMessage=(result,format)=>sharedClaimAllMessage(result,format,'referral rewards');

// The same referral totals and "Claim all" on the Rewards page, next to X rewards and creator fees.
export async function refreshReferralClaimPanel(appState,{document=globalThis.document}={}) {
  const panel=earningsPanel(document,'referral-claim-panel',document.querySelector('#creator-claim-panel')||document.querySelector('#x-claim-panel'));
  if(!panel)return;
  const session=appState.captureWalletSession?.();
  if(!session?.address){panel.hidden=true;panel.replaceChildren();publishRewardCategory('referral',{status:'wallet'});return;}
  // Waits for the sign-in that connecting starts by itself, so the card never asks for a separate one.
  await appState.ensureReferralSession?.(session,{interactive:false})?.catch(()=>false);if(appState.isWalletSessionCurrent&&!appState.isWalletSessionCurrent(session))return;
  const load=async()=>{const data=(await appState.apiRequest(`/api/referral-claims?wallet=${encodeURIComponent(session.address)}`)).data;adoptReferralMinimum(data);return data;};
  let data,listing,trading;
  try{[data,listing,{data:trading}]=await Promise.all([load(),loadPairedClaims(appState,session),refreshPendingTradeClaims(appState,session)]);}
  catch(error){
    if(!appState.isWalletSessionCurrent?.(session))return;
    publishRewardCategory('referral',{status:error?.status===401?'signin':'unavailable'});
    // Signed out: the creator fee panel shows the one sign-in button; this panel fills in after it.
    if(error?.status===401){panel.hidden=true;panel.replaceChildren();return;}
    renderEarningsPanelNotice(panel,{title:'Referral bonus',unauthorized:false});
    return;
  }
  if(!appState.isWalletSessionCurrent?.(session)||data?.wallet!==session.address)return;
  const summary=summarizeReferralEarnings([...(data.claims||[]),...tradeReferralSolClaims(trading)],data.coins);
  const sol=value=>`${lamportsToSol(value)} SOL`;
  for(const coin of summary.coins)coin.detail=coinSourceDetail(coin,sol);
  const tradingCoins=tradeReferralPairedCoins(trading);
  renderClaimPanel(listing);
  publishRewardCategory('referral',{status:'ready',rows:claimRows([...(data.claims||[]),...tradeReferralSolClaims(trading)],data.coins,claim=>`L${claim.level}${claim.source==='app-trade-fee'?' trading':''}`),
    tokens:tokenTotals([...pairedCoins(listing,'referral'),...tradingCoins],pairedTotals)});

  function renderClaimPanel(paired) {
    const pairedRows=[...pairedCoins(paired,'referral'),...tradingCoins];
    renderEarningsPanel(panel,{onRefresh:()=>refreshReferralClaimPanel(appState,{document}),title:'Referral bonus',summary,paired:pairedRows,breakdown:referralSourceBreakdown(summary,pairedRows,sol),claimLabel:'Claim all referral bonus',buttonId:'referral-panel-claim-all',
      protectAmounts:true,
      note:`Creator-fee and trading-fee commissions accrue in their collected asset. Unclaimed commissions remain owed; only verified payments count as claimed. Creator-fee rewards can be claimed from ${referralMinimumSol()} SOL per coin and level.`,
      onCheckReceipt:async mint=>{
        await checkPairedReceipts({appState,session,data:paired,kind:'referral',mint});
        await refreshReferralClaimPanel(appState,{document});
      },
      onClaimCoin:mint=>claim(mint,paired),onClaim:()=>claim(null,paired)});
    mountReceiptContinuation(panel,{appState,session,kind:'referral',data:paired,refresh:renderClaimPanel});
    if(trading.claims.length)applyTradeReferralMetricRoles(panel);
  }
  async function claim(mint,paired){
    await claimReferralsEverywhere({appState,session,mint,paired,format:lamportsToSol,loadSol:async()=>(await load())?.claims||[]});
    await refreshReferralClaimPanel(appState,{document});
  }
}

// Claims one coin (mint) or every coin (null) and reports all asset outcomes together.
export async function claimReferralsEverywhere({appState,session,mint,paired,format,loadSol}) {
  try{
    // Report the approved payout as paid once Solana confirms it; the server's answer follows.
    const onSigned=(results,preparedList)=>{void watchClaimPayments(appState,session,{results,preparedList,
      onConfirmed:paid=>appState.showToast(confirmedClaimMessage(paid,format,'referral rewards'))});};
    const stages=claimStageReporting(appState,{onSigned});
    const together=createClaimTogether(walletClaimSigner(appState,session,stages.signer),3);
    const shared={session,mint,together,ensureSession:stages.ensureSession,assertCurrent:s=>appState.assertWalletSessionCurrent(s),
      request:(...args)=>appState.apiRequest(...args)};
    const reviewedTrading=refreshPendingTradeClaims(appState,session,mint);
    const trading=async()=>{
      const {data,pending}=await reviewedTrading;
      return {...data,claims:data.claims.filter(row=>!pending.has(tradeClaimKey(row)))};
    };
    const [outcome,tokens,tradeTokens]=await Promise.all([
      claimAllReferralRewards({...shared,load:async()=>[...await loadSol(),...tradeReferralSolClaims(await trading())]}),
      claimAllPaired({...shared,appState,kind:'referral',load:()=>loadPairedClaims(appState,session,{fresh:true})}),
      claimAllTradeReferralTokens({...shared,load:trading})]);
    const {data}=await reviewedTrading;
    const verifying=data.claims.filter(row=>row.status==='verification-pending'&&(!mint||row.mint===mint)).length;
    const tokenOutcome={paidCoins:tokens.paidCoins+tradeTokens.paidCoins,pending:tokens.pending+tradeTokens.pending+verifying,
      failures:[...tokens.failures,...tradeTokens.failures],paidText:[...tokens.paidText,...tradeTokens.paidText]};
    const message=combinedClaimMessage(outcome,tokenOutcome,format,'referral rewards');
    appState.showToast(outcome.accruing&&/^No unclaimed/.test(message)?referralMinimumMessage():message);
  }catch(error){appState.showToast(error.message||'Referral claim unavailable.');}
}

export async function claimAllTradeReferralTokens({session,load,mint=null,ensureSession,assertCurrent,request,together=null}){
  const paid=new Map();
  const outcome=await claimAllGroups({together,load:async()=>{
    const data=await load();
    return (data.claims||[]).filter(row=>row.source==='app-trade-fee'&&row.status==='claimable'
      &&row.quoteMint!=='So11111111111111111111111111111111111111112'&&(!mint||row.mint===mint))
      .map(claim=>({key:`${claim.quoteId}:${claim.level}`,mint:claim.mint,amountLamports:0n,claim,
        coin:tradeReferralPairedCoins({claims:[claim]})[0]}));
  },claimGroup:async(group,wrap)=>{
    const proof=await claimReferralReward({session,claim:group.claim,ensureSession,assertCurrent,request:wrap?wrap(request):request});
    if(proof.status!=='finalized')return 'pending';
    const prior=paid.get(group.claim.quoteMint)||{amount:0n,format:group.coin.format};
    prior.amount+=BigInt(group.claim.amountRaw);paid.set(group.claim.quoteMint,prior);return 'paid';
  }});
  return {...outcome,paidText:[...paid.values()].map(row=>row.format(row.amount))};
}

const cell=(tag,text,className)=>{const node=document.createElement(tag);node.textContent=text;if(className)node.className=className;return node;};

// Totals, a per-level split, a per-coin breakdown and one "Claim all" button.
// `paired` lists pair-token coins (amounts in their own token), shown and claimed with the SOL ones.
export function renderReferralEarnings(panel,summary,{format,onClaimAll,onClaimCoin,onCheckReceipt,paired=[]}) {
  if(!panel)return;
  panel.replaceChildren();
  const sol=value=>`${format(value.toString())} SOL`;
  panel.hidden=summary.total.earned<=0n&&!paired.length;
  if(panel.hidden)return;
  const parts=field=>[...(summary.total[field]>0n?[sol(summary.total[field])]:[]),...pairedTotals(paired,field)];
  const amounts=field=>parts(field).length?parts(field):['0 SOL'];
  const head=document.createElement('div');head.className='referral-ledger-row payout-summary-row';
  const totals=document.createElement('div');totals.className='payout-summary-totals';
  totals.append(labelledAssetAmounts(document,'strong','Total earned',amounts('earned')),labelledAssetAmounts(document,'small','Claimed',amounts('paid')),
    labelledAssetAmounts(document,'small','Unclaimed',amounts('claimable')));
  if(parts('pending').length)totals.append(labelledAssetAmounts(document,'small','Verifying',parts('pending')));
  const actions=document.createElement('div');actions.className='referral-receipt-actions';
  if(parts('claimable').length){
    const button=cell('button','','primary-button payout-amount-button');button.type='button';button.id='referral-claim-all';
    const renderButton=()=>button.replaceChildren(document.createTextNode('Claim all'),assetAmountGroups(document,parts('claimable')));
    renderButton();
    button.addEventListener('click',async()=>{
      if(panel.dataset.claiming)return;
      panel.dataset.claiming='true';
      for(const other of panel.querySelectorAll('button'))other.disabled=true;
      const stopStage=trackClaimStage(button);
      try{await onClaimAll();}finally{
        stopStage();delete panel.dataset.claiming;
        for(const other of panel.querySelectorAll('button'))other.disabled=false;
        if(button.isConnected)renderButton();
      }
    });
    actions.append(button);
  }
  head.append(totals,actions);
  const hint=cell('p',`Creator-fee and trading-fee commissions accrue in their collected asset. Unclaimed commissions remain owed; only verified payments count as claimed. Creator-fee rewards can be claimed from ${referralMinimumSol()} SOL per coin and level.`,'field-help');
  const sources=document.createElement('div');sources.className='referral-earnings-levels referral-earnings-sources';
  for(const row of referralSourceBreakdown(summary,paired,sol)){
    const line=document.createElement('div');line.className='referral-ledger-row payout-coin-row';line.dataset.referralSource=row.key;
    line.append(cell('strong',row.label),labelledAssetAmounts(document,'span','Earned',row.earned),labelledAssetAmounts(document,'small','Unclaimed',row.claimable.length?row.claimable:['0 SOL']));
    sources.append(line);
  }
  const levels=document.createElement('div');levels.className='referral-earnings-levels';
  for(const level of [1,2,3]){
    const row=summary.levels[level];if(row.earned<=0n)continue;
    const line=document.createElement('div');line.className='referral-ledger-row payout-coin-row';
    line.append(cell('strong',`Level ${level}`),labelledAssetAmounts(document,'span','Earned',[sol(row.earned)]),labelledAssetAmounts(document,'small','Unclaimed',[sol(row.claimable)]));
    levels.append(line);
  }
  const coins=document.createElement('div');coins.className='referral-earnings-coins';
  for(const coin of summary.coins)coin.detail=coinSourceDetail(coin,sol);
  // Each coin can be claimed on its own (all its levels), or all coins at once above.
  const exclusive=action=>action&&(async mint=>{
    if(panel.dataset.claiming)return;
    panel.dataset.claiming='true';
    for(const button of panel.querySelectorAll('button'))button.disabled=true;
    try{await action(mint);}finally{delete panel.dataset.claiming;for(const button of panel.querySelectorAll('button'))button.disabled=false;}
  });
  coins.append(...claimCoinRows(document,{summary:{coins:[...summary.coins,...paired]},protectAmounts:true,onClaimCoin:exclusive(onClaimCoin),onCheckReceipt:exclusive(onCheckReceipt)}));
  panel.append(head,hint,...(sources.childElementCount?[cell('h4','By source'),sources]:[]),cell('h4','By level'),levels,cell('h4','By coin'),coins);
  applyTradeReferralMetricRoles(panel);
}
