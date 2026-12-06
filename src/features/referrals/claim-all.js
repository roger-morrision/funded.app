import {claimReferralReward,claimReferralRewardsBatch} from './claim-reward.js';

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
export async function claimAllReferralRewards({session,load,ensureSession,assertCurrent,request,maxSteps=60}) {
  const skipped=new Set(),failures=[];let paidLamports=0n,paidCoins=new Set(),pending=0;
  for(let step=0;step<maxSteps;step++){
    const claims=await load();
    const groups=new Map();
    for(const claim of claims||[]){
      const key=`${claim.mint}:${claim.level}`;
      if(claim.status!=='claimable'||skipped.has(key))continue;
      groups.set(key,[...(groups.get(key)||[]),claim]);
    }
    const [key,group]=groups.entries().next().value||[];
    if(!group)break;
    const shared={session,ensureSession,assertCurrent,request};
    try{
      const proof=group.length>1
        ?await claimReferralRewardsBatch({...shared,mint:group[0].mint,level:group[0].level})
        :await claimReferralReward({...shared,claim:group[0]});
      if(proof.status==='finalized'){
        paidLamports+=group.reduce((sum,item)=>sum+BigInt(item.amountLamports||'0'),0n);
        paidCoins.add(group[0].mint);
      }else{pending++;skipped.add(key);}
    }catch(error){
      failures.push({mint:group[0].mint,level:group[0].level,error:error?.message||'Referral claim unavailable.'});
      skipped.add(key);
    }
  }
  return {paidLamports,paidCoins:paidCoins.size,pending,failures};
}

export function claimAllMessage(result,format) {
  const parts=[];
  if(result.paidLamports>0n)parts.push(`${format(result.paidLamports.toString())} SOL paid from ${result.paidCoins} coin${result.paidCoins===1?'':'s'}.`);
  if(result.pending)parts.push(`${result.pending} payout${result.pending===1?' is':'s are'} still being verified; check again shortly.`);
  if(result.failures.length)parts.push(`${result.failures.length} could not be paid now: ${result.failures[0].error}`);
  return parts.join(' ')||'No unclaimed referral rewards right now.';
}

const cell=(tag,text,className)=>{const node=document.createElement(tag);node.textContent=text;if(className)node.className=className;return node;};

// Totals, a per-level split, a per-coin breakdown and one "Claim all" button.
export function renderReferralEarnings(panel,summary,{format,onClaimAll}) {
  if(!panel)return;
  panel.replaceChildren();
  const sol=value=>`${format(value.toString())} SOL`;
  panel.hidden=summary.total.earned<=0n;
  if(panel.hidden)return;
  const head=document.createElement('div');head.className='referral-ledger-row';
  const totals=document.createElement('div');
  totals.append(cell('strong',`Total earned ${sol(summary.total.earned)}`),document.createElement('br'),
    cell('small',`Claimed ${sol(summary.total.paid)} · Unclaimed ${sol(summary.total.claimable)}`
      +(summary.total.pending>0n?` · Verifying ${sol(summary.total.pending)}`:'')));
  const actions=document.createElement('div');actions.className='referral-receipt-actions';
  if(summary.total.claimable>0n){
    const idle=`Claim all (${sol(summary.total.claimable)})`;
    const button=cell('button',idle,'primary-button');button.type='button';button.id='referral-claim-all';
    button.addEventListener('click',async()=>{
      button.disabled=true;button.textContent='Claiming rewards…';
      try{await onClaimAll();}finally{if(button.isConnected){button.disabled=false;button.textContent=idle;}}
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
  for(const coin of summary.coins){
    const line=document.createElement('div');line.className='referral-ledger-row';line.dataset.mint=coin.mint;
    const split=[1,2,3].filter(level=>coin.levels[level].earned>0n).map(level=>`L${level} ${sol(coin.levels[level].earned)}`).join(' · ');
    const label=document.createElement('div');label.append(cell('strong',coin.label),document.createElement('br'),cell('small',split));
    line.append(label,cell('span',`Earned ${sol(coin.earned)}`),cell('small',`Claimed ${sol(coin.paid)} · Unclaimed ${sol(coin.claimable)}`));
    coins.append(line);
  }
  panel.append(head,hint,cell('h4','By level'),levels,cell('h4','By coin'),coins);
}
