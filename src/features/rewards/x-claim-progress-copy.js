const phases=Object.freeze({automation:'payout setup',vault:'reward vault setup',funding:'reward funding',reserve:'reward reserve',cycle:'payment setup',payout:'reward payout'});

// A phase label describes work, never proof that money has been paid.
export function xClaimProgressCopy({stage,phase}={}) {
  const known=typeof phase==='string'&&Object.hasOwn(phases,phase)?phase:null;
  const label=known?phases[known]:'X claim';
  if(stage==='preparing')return{phase:known,
    status:known?`Preparing ${label} transaction…`:'Verifying your X rewards on-chain and preparing the claim…',
    note:known?`Preparing the ${label} transaction before requesting wallet approval.`:'Checking the reward sources for this claim.'};
  if(stage==='awaiting-wallet')return{phase:known,status:`Approve ${label} in your wallet…`,
    note:`Waiting for wallet approval. Review the ${label} transaction and its network fee.`};
  if(stage==='verifying'&&!known)return{phase:null,status:'Verifying your X rewards on-chain and preparing the claim…',note:'Checking the reward sources for this claim.'};
  if(stage==='wallet-signed'||stage==='verifying')return{phase:known,
    status:`Verifying your approved ${label} transaction on-chain…`,
    note:stage==='wallet-signed'?'Wallet approval received. Checking this exact attempt before continuing.'
      :known?`Checking the same ${label} attempt. Further approvals may still be needed.`:'Checking the reward sources for this claim.'};
  return null;
}
