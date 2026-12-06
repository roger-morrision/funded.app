// Shared "Claim all" loop for creator fees, X rewards and referral rewards. Rewards stay in
// each coin's on-chain vaults; one click pays every coin in turn (one payout per group, which
// already combines all of that group's unpaid collections). The list is reloaded after each
// payout. A group still being verified, or failing, is skipped so the others are still paid.
export async function claimAllGroups({load,claimGroup,maxSteps=60}) {
  const skipped=new Set(),failures=[],paidCoins=new Set();
  let paidLamports=0n,pending=0;
  for(let step=0;step<maxSteps;step++){
    const group=(await load()||[]).find(item=>!skipped.has(item.key));
    if(!group)break;
    try{
      const outcome=await claimGroup(group);
      if(outcome==='paid'){paidLamports+=BigInt(group.amountLamports||0);paidCoins.add(group.mint);}
      else{pending++;skipped.add(group.key);}
    }catch(error){
      failures.push({mint:group.mint,key:group.key,error:error?.message||'Claim unavailable.'});
      skipped.add(group.key);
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

// A "Claim all (X SOL)" button that disables itself while claiming.
export function claimAllButton({label,amountLamports,amountText=null,onClaim,id}) {
  const idle=`${label} (${amountText||`${lamportsToSol(amountLamports)} SOL`})`;
  const button=document.createElement('button');button.type='button';button.className='primary-button';button.textContent=idle;
  if(id)button.id=id;
  button.addEventListener('click',async()=>{
    button.disabled=true;button.textContent='Claiming…';
    try{await onClaim();}finally{if(button.isConnected){button.disabled=false;button.textContent=idle;}}
  });
  return button;
}
