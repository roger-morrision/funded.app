import { setXHandleText } from '../shared/x-handles.js';
import { asyncRegion } from '../shared/async-region.js';
import { transactionProgress } from '../experience/transaction-progress-view.js';
import { loadTokenArtwork } from '../shared/token-artwork.js';
import { syncXAccountPresentation } from './x-account-view.js';
import { groupXClaimsByCoin } from './x-claim-groups.js';
import { openXClaimDialog } from './x-claim-dialog.js';
import {assetAmountGroups} from '../shared/claim-all-loop.js';
export async function loadXIdentity({
  renderXClaimSummary,
  syncXClaimFlow,
  refreshXClaims,
  resetSolClaimStatus,
  watchlistSync,
  restoreWalletFavorites,
  apiRequest,
  document = globalThis.document,
}) {
  const button = document.querySelector('#x-sign-in');
  const status = document.querySelector('#x-identity-status');
  if (!button || !status) return;
  try {
    const result = await apiRequest('/api/x/me');
    if (!result.available) { void restoreWalletFavorites({ force: true }).then(restored => { if (!restored) void watchlistSync.setIdentity(undefined); }); status.textContent = 'X sign-in is temporarily unavailable. Please try again later.'; button.disabled = true; button.dataset.connected = 'false';button.textContent='Sign in with X'; renderXClaimSummary(null);syncXClaimFlow(); return; }
    if (result.data?.authenticated) {
      button.disabled = false;
      const user = result.data.user;
      void watchlistSync.setIdentity(String(user.id));
      const identityHandle = document.createElement('span');
      identityHandle.className = 'x-account-handle'; setXHandleText(identityHandle, `@${user.username}`, `@${user.username}`);
      status.replaceChildren(document.createTextNode('Connected as '), identityHandle);
      button.textContent = 'Sign out of X';
      button.dataset.connected = 'true';
      const handle = document.querySelector('#sol-claim-x-account');
      if (handle) handle.value = `@${user.username}`;
      await refreshXClaims();
      resetSolClaimStatus();
    } else {
      const configured = result.data?.configured === true;
      status.textContent = configured ? 'Sign in to see rewards linked to your X account.' : 'X sign-in is temporarily unavailable.';
      button.textContent = 'Sign in with X';
      button.dataset.connected = 'false';
      void restoreWalletFavorites({ force: true }).then(restored => { if (!restored) void watchlistSync.setIdentity(null); });
      button.disabled = !configured;
      const claimId=document.querySelector('#sol-claim-id');if(claimId)claimId.value='';
      const check=document.querySelector('#claim-binding-agree');if(check)check.checked=false;
      document.querySelector('#sol-claim-list')?.replaceChildren();
      const list=document.querySelector('#sol-claim-list');if(list)list.textContent='Sign in with X to see your rewards.';
      renderXClaimSummary(null);
      resetSolClaimStatus();
    }
  } catch (error) { button.dataset.connected='false';button.disabled=true;button.textContent='Sign in with X';void restoreWalletFavorites({ force: true }).then(restored => { if (!restored) void watchlistSync.setIdentity(undefined); }); status.textContent = error.message || 'X identity status is unavailable.'; renderXClaimSummary(null);syncXClaimFlow(); }
  finally {
    if(button.dataset.connected!=='true'){
      const bar=document.querySelector('#x-claim-all-bar');
      if(bar){bar.replaceChildren();bar.hidden=true;}
    }
    syncXAccountPresentation(document);
  }
}

export async function refreshXClaims({
  renderXClaimSummary,
  syncXClaimFlow,
  verifiedLaunchPolicyForMint,
  updateClaimBindingReview,
  resetSolClaimStatus,
  apiRequest,
  document = globalThis.document,
}) {
  const list = document.querySelector('#sol-claim-list');
  if (!list) return;
  const region=asyncRegion(list,()=>refreshXClaims({renderXClaimSummary,syncXClaimFlow,verifiedLaunchPolicyForMint,updateClaimBindingReview,resetSolClaimStatus,apiRequest,document}));
  if(region.busy)return;
  region.set('loading');
  list.replaceChildren();
  const clearSelection=()=>{const id=document.querySelector('#sol-claim-id');if(id)id.value='';const check=document.querySelector('#claim-binding-agree');if(check)check.checked=false;};
  try {
    const result = await apiRequest('/api/x-fee/claims');
    if (!result.available) { clearSelection();list.textContent='Rewards are temporarily unavailable.';region.set('unavailable');renderXClaimSummary(null); syncXClaimFlow(); return; }
    const claims = (result.data.claims || []).filter(claim => claim.scope === 'per-mint-v3');
    region.set(claims.length?'ready':'empty');
    renderXClaimSummary(claims);
    if (!claims.length) { clearSelection();list.textContent = 'No funded SOL rewards are available for this account.'; syncXClaimFlow(); return claims; }
    clearSelection();
    const claimsByAction = groupXClaimsByCoin(claims);
    for (const claim of claimsByAction) {
      const row=document.createElement('div');row.className=`x-claim-reward${claim.receiptVerified?' x-claim-reward-paid':''}`;row.dataset.claimId=claim.id;row.dataset.mint=claim.mint;
      row.dataset.claimStatus=claim.status;row.dataset.rewardCount=String(claim.rewardCount||1);
      if(claim.canPrepare)row.dataset.canPrepare='true';
      row.dataset.claimScope='per-mint-v3';
      row.dataset.amountLamports=String(claim.amountLamports || '');
      const state=document.createElement('span');state.className=`x-claim-reward-state ${claim.receiptVerified?'paid':claim.canPrepare?'ready':'pending'}`;
      state.textContent=claim.receiptVerified?'Paid':transactionProgress('claim',claim).stage;
      state.title=transactionProgress('claim',claim).detail;
      const copy=document.createElement('div');copy.className='x-claim-reward-copy';
      const launch=verifiedLaunchPolicyForMint(claim.mint);
      const coinLabel=launch?.symbol||launch?.name||`Coin ${String(claim.mint||'').slice(0,6)}…`;
      const coin=document.createElement('a');coin.className='x-claim-coin';coin.href=`/token/${encodeURIComponent(claim.mint)}`;coin.title=launch?.name||coinLabel;
      const avatar=document.createElement('span');avatar.className='x-claim-token-logo';avatar.textContent=coinLabel.slice(0,1);avatar.setAttribute('aria-hidden','true');
      const symbol=document.createElement('span');symbol.className='x-claim-token-symbol';symbol.textContent=coinLabel;
      coin.append(avatar,symbol);
      const amount=document.createElement('strong');amount.textContent=claim.amountSol==null?'Amount unavailable':claim.receiptVerified?`Claimed ${claim.amountSol} SOL`:`Unclaimed ${claim.amountSol} SOL`;
      if(claim.amountSol!=null)amount.replaceChildren(document.createTextNode(claim.receiptVerified?'Claimed ':'Unclaimed '),assetAmountGroups(document,[`${claim.amountSol} SOL`]));
      const context=document.createElement('small');context.textContent=claim.receiptVerified?`To ${claim.payoutWallet?`${claim.payoutWallet.slice(0,4)}…${claim.payoutWallet.slice(-4)}`:'verified wallet'}`:claim.canPrepare?(claim.pendingSol?`${claim.pendingSol} SOL more is still being funded.`:''):'Check funding, eligibility and the existing payment outcome.';
      if(claim.receiptVerified&&claim.payoutWallet)context.title=claim.payoutWallet;
      copy.append(coin,amount);if(context.textContent)copy.append(context);
      if(!claim.receiptVerified&&claim.claimedSol!=null){const claimed=document.createElement('small');claimed.className='x-claim-claimed';claimed.append(document.createTextNode('Claimed: '),assetAmountGroups(document,[`${claim.claimedSol} SOL`]));copy.append(claimed);}
      if (claim.receiptVerified) {
        const paidTime=document.createElement('time');paidTime.className='x-claim-paid-time';
        const paidDate=claim.paidAt?new Date(claim.paidAt):null;
        if (paidDate && Number.isFinite(paidDate.getTime())) {
          paidTime.dateTime=paidDate.toISOString();
          paidTime.textContent=`Paid ${paidDate.toLocaleString(undefined,{year:'numeric',month:'short',day:'numeric',hour:'numeric',minute:'2-digit',timeZoneName:'short'})}`;
        } else paidTime.textContent='Paid time unavailable';
        copy.append(paidTime);
      }
      row.append(state,copy);
      row.dataset.claimSummary=`${amount.textContent} from ${coinLabel}`;
      if(claim.canPrepare){
        const select=document.createElement('button');select.type='button';select.className='secondary-button';select.textContent=claim.amountSol==null||claim.pendingSol?'Claim':`Claim ${claim.amountSol} SOL`;select.dataset.claimMint=claim.mint;
        select.addEventListener('click',()=>{
          const id=document.querySelector('#sol-claim-id');if(id)id.value=claim.id;
          updateClaimBindingReview();resetSolClaimStatus();
          openXClaimDialog({onClose:()=>{clearSelection();updateClaimBindingReview();resetSolClaimStatus();}});
        });row.append(select);
      }
      if(claim.receiptVerified&&claim.payoutSignature){const receipt=document.createElement('a');receipt.className='payment-receipt-link';receipt.href=`https://explorer.solana.com/tx/${encodeURIComponent(claim.payoutSignature)}${import.meta.env?.VITE_SOLANA_CLUSTER==='mainnet-beta'?'':'?cluster=devnet'}`;receipt.textContent='↗';receipt.setAttribute('aria-label','View X reward payment on Solana Explorer');receipt.title='View payment on Solana Explorer';receipt.target='_blank';receipt.rel='noopener noreferrer';row.append(receipt);}
      list.append(row);
      loadTokenArtwork(avatar,claim.mint,launch?.imageUri);
    }
    syncXClaimFlow();
    return claims;
  } catch (error) { clearSelection();region.set('unavailable');list.textContent = error.message || 'Rewards are temporarily unavailable.';renderXClaimSummary(null); syncXClaimFlow(); }
}
