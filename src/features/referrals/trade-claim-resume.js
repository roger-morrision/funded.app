import {claimReferralReward} from './claim-reward.js';
import {formatUnits} from '../shared/paired-claims.js';
import {labelledAssetAmounts} from '../shared/claim-all-loop.js';

// A previously approved reservation is separate from a new wallet approval.
// Merely listing it or clicking Claim All never resumes its execution.
export function renderTradeClaimResumes(panel,{appState,session,claims,onRefresh,document=panel.ownerDocument}){
 const seen=new Set();
 for(const claim of claims){
  if(claim.source!=='app-trade-fee'||claim.status!=='resume-ready'||claim.recipient!==session.address
   ||claim.wallet!==session.address||!/^[1-9A-HJ-NP-Za-km-z]{64,88}$/.test(claim.signature||'')||claim.payoutSignature!==claim.signature)continue;
  const key=claim.quoteId+':'+claim.level;if(seen.has(key))continue;seen.add(key);
  const frame=document.createElement('div');frame.className='panel';
  const row=document.createElement('div');row.className='referral-ledger-row payout-coin-row';row.id='trade-claim-resume-'+key;
  const identity=document.createElement('div');identity.className='earnings-token-identity';
  const link=document.createElement('a');link.textContent=`${claim.mint.slice(0,4)}…${claim.mint.slice(-4)} · Level ${claim.level}`;
  link.href='/token/'+encodeURIComponent(claim.mint);identity.append(link);
  const asset=claim.asset==='SOL'?'SOL':`${claim.quoteMint.slice(0,4)}…${claim.quoteMint.slice(-4)}`;
  const amount=labelledAssetAmounts(document,'span','Saved claim',[`${formatUnits(claim.amountRaw,claim.quoteDecimals)} ${asset}`]);
  const button=document.createElement('button');button.type='button';button.className='secondary-button';button.textContent='Resume saved claim';
  button.addEventListener('click',async()=>{
   if(panel.dataset.claiming)return;
   panel.dataset.claiming='true';for(const node of panel.querySelectorAll('button'))node.disabled=true;
   try{
    const proof=await claimReferralReward({session,claim,resume:true,
     assertCurrent:s=>appState.assertWalletSessionCurrent(s),ensureSession:s=>appState.walletSignIn.ensure(s),
     request:(...args)=>appState.apiRequest(...args)});
    appState.showToast(proof.status==='finalized'?'Saved claim payment verified.':'Saved claim is being verified. Check its original receipt again shortly.');
   }catch(error){appState.showToast(error.message||'Check this saved claim again.');}
   finally{
    delete panel.dataset.claiming;for(const node of panel.querySelectorAll('button'))node.disabled=false;
    if(appState.isWalletSessionCurrent?.(session))await onRefresh();
   }
  });
  row.append(identity,amount,button);frame.append(row);panel.append(frame);
 }
}
