import {claimXRewardsBatch} from '../../features/rewards/claim-x-reward.js';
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
    // One click pays every ready X reward of this token in a single payout.
    const count=1+[...document.querySelectorAll('#sol-claim-list [data-claim-id]')]
      .filter(item=>item!==row&&item.dataset.mint===mint&&item.dataset.canPrepare==='true'&&item.dataset.claimScope==='per-mint-v3').length;
    try {
      status.textContent=count>1?`Claiming ${count} X rewards in one payout. The app pays the network fee…`
        :'Claiming your X reward. The app pays the network fee…';
      const proof=await claimXRewardsBatch({session,mint,
        ensureSession:s=>appState.walletSignIn.ensure(s),assertCurrent:s=>appState.assertWalletSessionCurrent(s),
        request:(...args)=>appState.apiRequest(...args)});
      status.textContent=proof.collections.length>1?`${proof.collections.length} X rewards paid in one payout and verified.`:'X reward paid and verified.';
      await appState.refreshXClaims();
    } catch(error) {
      status.textContent=error.message||'V3 X payout is unavailable.';
    }
    finally { button.disabled=false;appState.syncXClaimFlow(); }
  }

  return { renderXClaimSummary, loadXIdentity, refreshXClaims, submitV3XClaim };
}
