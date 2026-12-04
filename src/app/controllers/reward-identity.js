import {claimXReward} from '../../features/rewards/claim-x-reward.js';
// Dependencies and mutable application state are read live through appState.
export function createRewardIdentityController(appState) {
  // app-source: 1004
  function renderXClaimSummary(claims) {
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
    return appState.refreshXClaimsFeature({ renderXClaimSummary: appState.renderXClaimSummary, syncXClaimFlow: appState.syncXClaimFlow, verifiedLaunchPolicyForMint: appState.verifiedLaunchPolicyForMint, updateClaimBindingReview: appState.updateClaimBindingReview, resetSolClaimStatus: appState.resetSolClaimStatus, apiRequest: appState.apiRequest });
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
    // Several collections of one token each carry their own reward; claim them
    // together so one click covers every ready reward for that token.
    const batch=[row,...[...document.querySelectorAll('#sol-claim-list [data-claim-id]')]
      .filter(item=>item!==row&&item.dataset.mint===mint&&item.dataset.canPrepare==='true'&&item.dataset.claimScope==='per-mint-v3')];
    let paid=0;
    try {
      for(const item of batch){
        status.textContent=batch.length>1?`Claiming X reward ${paid+1} of ${batch.length}. The app pays the network fee…`
          :'Claiming your X reward. The app pays the network fee…';
        await claimXReward({session,mint,collectionSignature:item.dataset.claimId,amountLamports:item.dataset.amountLamports,
          ensureSession:s=>appState.walletSignIn.ensure(s),assertCurrent:s=>appState.assertWalletSessionCurrent(s),
          request:(...args)=>appState.apiRequest(...args)});
        paid++;
      }
      status.textContent=batch.length>1?`${paid} X rewards paid and verified.`:'X reward paid and verified.';
      await appState.refreshXClaims();
    } catch(error) {
      status.textContent=(paid?`${paid} of ${batch.length} claimed. `:'')+(error.message||'V3 X payout is unavailable.');
      if(paid)appState.refreshXClaims().catch(()=>{});
    }
    finally { button.disabled=false;appState.syncXClaimFlow(); }
  }

  return { renderXClaimSummary, loadXIdentity, refreshXClaims, submitV3XClaim };
}
