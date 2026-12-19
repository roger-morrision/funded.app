import {claimXRewardsBatch} from '../../features/rewards/claim-x-reward.js';
import {createClaimProgress} from '../../features/rewards/claim-progress.js';
import {xClaimProgressCopy} from '../../features/rewards/x-claim-progress-copy.js';
import {walletPayingRequest,WALLET_CLAIM_PENDING,unusableXWalletApproval} from '../../features/shared/wallet-claim.js';
import {refreshXClaimAll} from '../../features/rewards/x-claim-all.js';
import {refreshCreatorClaimPanel} from '../../features/fees/creator-claim-all.js';
import {refreshReferralClaimPanel} from '../../features/referrals/claim-all.js';
import {publishRewardCategory,xRows} from '../../features/rewards/overview-feed.js';
import {markClaimInProgress,clearClaimInProgress,claimInProgress} from '../../features/shared/claim-progress-store.js';
import {claimStageReporting,reportClaimStage,trackClaimStage} from '../../features/shared/claim-stage.js';
// Dependencies and mutable application state are read live through appState.
export function createRewardIdentityController(appState) {
  // Wallet rewards do not require an X account. Mount them on wallet restoration
  // and identity changes even when X is signed out or its request is unavailable.
  async function refreshWalletClaimPanels() {
    await Promise.allSettled([refreshCreatorClaimPanel(appState),refreshReferralClaimPanel(appState)]);
  }
  // app-source: 1004
  function renderXClaimSummary(claims) {
    // The Rewards overview card shows the same X list (or why it is empty).
    const signIn=document.querySelector('#x-sign-in');
    publishRewardCategory('x',Array.isArray(claims)?{status:'ready',rows:xRows(claims,mint=>appState.verifiedLaunchPolicyForMint?.(mint)),empty:'No X account rewards yet.'}
      :{status:signIn?.dataset.connected==='true'||signIn?.disabled?'unavailable':'x-signin'});
    return appState.renderXClaimSummaryFeature(claims, {  });
  }
  // app-source-end

  // app-source: 1005
  async function loadXIdentity() {
    return appState.loadXIdentityFeature({ renderXClaimSummary: appState.renderXClaimSummary, syncXClaimFlow: appState.syncXClaimFlow, refreshXClaims: appState.refreshXClaims, resetSolClaimStatus: appState.resetSolClaimStatus, watchlistSync: appState.watchlistSync, restoreWalletFavorites: appState.restoreWalletFavorites, apiRequest: appState.apiRequest });
  }
  // app-source-end

  // app-source: 1006
  async function refreshXClaims() {
    const claims = await appState.refreshXClaimsFeature({ renderXClaimSummary: appState.renderXClaimSummary, syncXClaimFlow: appState.syncXClaimFlow, verifiedLaunchPolicyForMint: appState.verifiedLaunchPolicyForMint, updateClaimBindingReview: appState.updateClaimBindingReview, resetSolClaimStatus: appState.resetSolClaimStatus, apiRequest: appState.apiRequest });
    // "Claim all" for X rewards above the list, and the creator fee panel beside it.
    void refreshXClaimAll(appState, claims).catch(() => {});
    void refreshWalletClaimPanels();
    watchXClaimProgress(claims);
    return claims;
  }
  // An approved X claim is still being sent or confirmed: the list checks again by itself
  // until the payment shows as paid, so nobody has to press Claim a second time.
  let progressTimer=null;
  function watchXClaimProgress(claims){
    clearTimeout(progressTimer);progressTimer=null;
    const wallet=appState.captureWalletSession?.()?.address;
    if(!wallet||!Array.isArray(claims))return;
    let open=false;
    for(const mint of new Set(claims.filter(row=>row?.scope==='per-mint-v3').map(row=>row.mint))){
      const claim={kind:'x',wallet,key:mint};
      if(!claimInProgress(claim))continue;
      if(!claims.some(row=>row.mint===mint&&row.status!=='paid'))clearClaimInProgress(claim);else open=true;
    }
    appState.syncXClaimFlow?.();
    if(open)progressTimer=setTimeout(()=>{void appState.refreshXClaims().catch(()=>{});},8000);
  }
  // app-source-end

  async function submitV3XClaim() {
    const button=document.querySelector('#sol-claim-submit');
    const status=document.querySelector('#sol-claim-status');
    const signature=document.querySelector('#sol-claim-id')?.value?.trim();
    const row=[...document.querySelectorAll('#sol-claim-list [data-claim-id]')]
      .find(item=>item.dataset.claimId===signature);
    const session=appState.captureWalletSession();
    const mint=row?.dataset.mint;
    if (!button || button.disabled || !status || !signature || !mint || row.dataset.claimScope!=='per-mint-v3'
      || !session?.address) return;
    button.disabled=true;
    const idleLabel=button.textContent;const stopStage=trackClaimStage(button);
    const progress=createClaimProgress(document.querySelector('#sol-claim-progress'),
      {explorerHref:signature=>`https://explorer.solana.com/tx/${encodeURIComponent(signature)}${appState.APP_EXPLORER_QUERY||''}`});
    let phase,providerWaiting=false,lastProgressKey='',paidEarly=false,flowDone=false;
    const showProgress=stage=>{
      if(paidEarly)return;
      reportClaimStage(stage==='verifying'&&!phase?'preparing':stage);
      const copy=xClaimProgressCopy({stage,phase});if(!copy)return;
      const key=`${stage}:${copy.phase||''}`;status.textContent=copy.status;
      progress.note(copy.note,{resetClock:key!==lastProgressKey});lastProgressKey=key;
    };
    progress.start();
    // Show paid as soon as the wallet-approved payout is confirmed on Solana. The server's
    // finalized check keeps running; its result replaces this, or the claim stays pending.
    const watchPayout=async(data,signed)=>{
      try{
        if(data?.phase!=='payout'||typeof signed?.walletSignedTransaction!=='string')return;
        const {Transaction}=await appState.getSolana(),tx=Transaction.from(appState.base64ToBytes(signed.walletSignedTransaction));
        const first=tx.signatures[0];if(String(first?.publicKey)!==session.address||!first.signature)return;
        const payout=appState.bs58.encode(first.signature);
        for(let n=0;n<90&&!flowDone;n++){
          await new Promise(resolve=>setTimeout(resolve,1000));if(flowDone)return;
          const rpc=await appState.getTradePreviewConnection();
          const seen=(await rpc.getSignatureStatuses([payout]).catch(()=>null))?.value?.[0];
          if(seen?.err)return;
          if(['confirmed','finalized'].includes(seen?.confirmationStatus)){
            if(flowDone)return;paidEarly=true;stopStage();progress.paid({amountLamports:data.amountLamports,signature:payout});button.textContent='Paid';
            status.textContent='X reward paid. Confirmed on Solana; the final check finishes in the background.';return;
          }
        }
      }catch{}
    };
    // One click pays every ready X reward of this token in a single payout.
    try {
      status.textContent='Verifying your X rewards on-chain and preparing the claim. This can take a minute…';
      const proof=await claimXRewardsBatch({session,mint,
        ensureSession:claimStageReporting(appState,{interactive:true}).ensureSession,assertCurrent:s=>appState.assertWalletSessionCurrent(s),
        request:walletPayingRequest(appState,session,undefined,{
          onApprovalRequested:()=>{providerWaiting=true;showProgress('awaiting-wallet');},
          onApprovalSigned:(data,signed)=>{providerWaiting=false;showProgress('wallet-signed');void watchPayout(data,signed);}}),
        onProgress:event=>{
          if(paidEarly)return;
          if(event.phase)phase=event.phase;
          showProgress(event.stage==='awaiting-wallet'&&!providerWaiting?'preparing':event.stage);
        },
        onStep:id=>progress.step(id),
        onVerifying:(_,check,total)=>{if(paidEarly)return;progress.note(`Still verifying every reward of this token on-chain (check ${check} of ${total}). This can take a minute.`);
          status.textContent='Verifying every reward of this token on-chain before paying. This can take a minute…';}});
      flowDone=true;clearClaimInProgress({kind:'x',wallet:session.address,key:mint});
      progress.success({amountLamports:proof.amountLamports,signature:proof.payment.signature});
      status.textContent='X rewards paid and verified.';
      try { await appState.refreshXClaims(); }
      catch { status.textContent='X rewards paid and verified. Refresh Rewards to update the list.'; }
    } catch(error) {
      flowDone=true;
      if(paidEarly&&!unusableXWalletApproval(error,{mint,wallet:session.address})){
        // The payout is already confirmed on Solana; the list catches up when the server finishes.
        markClaimInProgress({kind:'x',wallet:session.address,key:mint});
        status.textContent='X reward paid. Confirmed on Solana; the final check finishes in the background.';
        void appState.refreshXClaims().catch(()=>{});return;
      }
      status.textContent=error.message||'V3 X payout is unavailable.';
      if(unusableXWalletApproval(error,{mint,wallet:session.address}))progress.blocked(error.message);
      else if(error?.originalOnly===true||[WALLET_CLAIM_PENDING,'X_WALLET_CLAIM_PENDING','X_WALLET_APPROVAL_STOPPED','X_WALLET_ORIGINAL_PENDING'].includes(error?.code)){
        markClaimInProgress({kind:'x',wallet:session.address,key:mint});
        progress.pending('Your approved claim is being sent and confirmed. This page checks again by itself; no need to claim again.');
        void appState.refreshXClaims().catch(()=>{});
      }
      else progress.fail(error.message||'V3 X payout is unavailable.');
    }
    finally { stopStage();progress.stop();button.textContent=idleLabel;button.disabled=false;appState.syncXClaimFlow(); }
  }

  return { renderXClaimSummary, loadXIdentity, refreshXClaims, refreshWalletClaimPanels, submitV3XClaim };
}
