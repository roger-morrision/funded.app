// Shared "Claim all" loop for creator fees, X rewards and referral rewards. Rewards stay in
// each coin's on-chain vaults. A group can contain one or more unpaid collections.
// A group still being verified, or failing, is skipped so the others are still paid.
// A coordinated click finishes shared wallet approval before starting the
// individual Standard claims. Serial requests have their own relay and result.
export function sequenceClaimApprovals(together,lists) {
  let release;
  let next=new Promise(resolve=>{release=resolve;});
  return {...together,
    finishGrouped(){if(--lists===0)release();},
    enqueueIndividual(claim){
      const task=next.then(claim);
      next=task.catch(()=>{});
      return task;
    },
  };
}

export async function claimAllGroups({load,claimGroup,maxSteps=60,together=null}) {
  const skipped=new Set(),failures=[],paidCoins=new Set();
  let paidLamports=0n,pending=0;
  async function claim(group,wrap) {
    try{
      const outcome=await claimGroup(group,wrap);
      if(outcome==='paid'){paidLamports+=BigInt(group.amountLamports||0);paidCoins.add(group.mint);}
      else{pending++;skipped.add(group.key);}
    }catch(error){
      failures.push({mint:group.mint,key:group.key,error:error?.message||'Claim unavailable.'});
      skipped.add(group.key);
    }
  }
  if(together){
    const grouped=[],individual=[];
    try{
      try{
        for(const group of (await load()||[]).slice(0,maxSteps)){
          (group.individualApproval?individual:grouped).push(group);
        }
      }finally{together.join(grouped.length);}
      await Promise.all(grouped.map(async group=>{
        const task=together.task();
        try{await claim(group,task.wrap);}finally{task.done();}
      }));
    }finally{together.finishGrouped?.();}
    for(const group of individual){
      if(together.enqueueIndividual)await together.enqueueIndividual(()=>claim(group));
      else await claim(group);
    }
  }else{
    for(let step=0;step<maxSteps;step++){
      const group=(await load()||[]).find(item=>!skipped.has(item.key));
      if(!group)break;
      if(group.individualApproval)skipped.add(group.key);
      await claim(group);
    }
  }
  return {paidLamports,paidCoins:paidCoins.size,pending,failures};
}

export function claimAllMessage(result,format,noun='rewards') {
  const parts=[];
  if(result.paidLamports>0n)parts.push(`${format(result.paidLamports.toString())} SOL paid from ${result.paidCoins} coin${result.paidCoins===1?'':'s'}.`);
  if(result.pending)parts.push(`${result.pending} payout${result.pending===1?' is':'s are'} still being verified; check again shortly.`);
  if(result.failures.length)parts.push(`${result.failures.length} could not be paid now: ${result.failures[0].error}`);
  return parts.join(' ')||`No unclaimed ${noun} right now.`;
}

export const lamportsToSol=value=>{
  const amount=BigInt(value||0),whole=amount/1_000_000_000n;
  const fraction=String(amount%1_000_000_000n).padStart(9,'0').replace(/0+$/,'');
  return `${whole}${fraction?`.${fraction}`:''}`;
};

// Keep each exact amount and its unit together while allowing asset groups to
// wrap independently. These nodes contain display text only, never HTML.
export function assetAmountGroups(document,amounts){
  const group=document.createElement('span');group.className='payout-amount-groups';
  amounts.forEach((amount,index)=>{
    if(index)group.append(document.createTextNode(' + '));
    const value=document.createElement('span');value.className='payout-asset-amount';value.textContent=amount;
    group.append(value);
  });
  return group;
}
export function labelledAssetAmounts(document,tag,label,amounts){
  const node=document.createElement(tag);node.className='payout-amount-line';
  node.append(document.createTextNode(`${label} `),assetAmountGroups(document,amounts));return node;
}

// A "Claim all (X SOL)" button that disables itself while claiming.
export function claimAllButton({label,amountLamports,amountText=null,amountParts=null,onClaim,id}) {
  const idle=`${label} (${amountText||`${lamportsToSol(amountLamports)} SOL`})`;
  const button=document.createElement('button');button.type='button';button.className='primary-button';button.textContent=idle;
  const render=()=>{
    if(!amountParts){button.textContent=idle;return;}
    button.classList.add('payout-amount-button');
    button.replaceChildren(document.createTextNode(label),assetAmountGroups(document,amountParts));
  };
  render();
  if(id)button.id=id;
  button.addEventListener('click',async()=>{
    button.disabled=true;button.textContent='Claiming…';
    try{await onClaim();}finally{if(button.isConnected){button.disabled=false;render();}}
  });
  return button;
}
