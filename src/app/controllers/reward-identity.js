import {claimXRewardsBatch} from '../../features/rewards/claim-x-reward.js';
import {createClaimProgress} from '../../features/rewards/claim-progress.js';
import {walletPayingRequest,WALLET_CLAIM_PENDING} from '../../features/shared/wallet-claim.js';
import {refreshXClaimAll} from '../../features/rewards/x-claim-all.js';
import {refreshCreatorClaimPanel} from '../../features/fees/creator-claim-all.js';
import {refreshReferralClaimPanel} from '../../features/referrals/claim-all.js';
// Dependencies and mutable application state are read live through appState.
export function createRewardIdentityController(appState) {
  // Wallet rewards do not require an X account. Mount them on wallet restoration
  // and identity changes even when X is signed out or its request is unavailable.
  async function refreshWalletClaimPanels() {
    await Promise.allSettled([refreshCreatorClaimPanel(appState),refreshReferralClaimPanel(appState)]);
  }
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
    const claims = await appState.refreshXClaimsFeature({ renderXClaimSummary: appState.renderXClaimSummary, syncXClaimFlow: appState.syncXClaimFlow, verifiedLaunchPolicyForMint: appState.verifiedLaunchPolicyForMint, updateClaimBindingReview: appState.updateClaimBindingReview, resetSolClaimStatus: appState.resetSolClaimStatus, apiRequest: appState.apiRequest });
    // "Claim all" for X rewards above the list, and the creator fee panel beside it.
    void refreshXClaimAll(appState, claims).catch(() => {});
    void refreshWalletClaimPanels();
    return claims;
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
    const idleLabel=button.textContent;button.textContent='Claiming…';
    const progress=createClaimProgress(document.querySelector('#sol-claim-progress'),
      {explorerHref:signature=>`https://explorer.solana.com/tx/${encodeURIComponent(signature)}${appState.APP_EXPLORER_QUERY||''}`});
    progress.start();
    // One click pays every ready X reward of this token in a single payout.
    try {
      status.textContent='Claiming your X rewards. Approve the claim in your wallet; it pays the network fee…';
      const proof=await claimXRewardsBatch({session,mint,
        ensureSession:s=>appState.walletSignIn.ensure(s,{interactive:true}),assertCurrent:s=>appState.assertWalletSessionCurrent(s),
        request:walletPayingRequest(appState,session),
        onStep:id=>progress.step(id),
        onVerifying:(_,check,total)=>{progress.note(`Still verifying every reward of this token on-chain (check ${check} of ${total}). This can take a minute.`);
          status.textContent='Verifying every reward of this token on-chain before paying. This can take a minute…';}});
      progress.success({amountLamports:proof.amountLamports,signature:proof.payment.signature});
      status.textContent='X rewards paid and verified.';
      try { await appState.refreshXClaims(); }
      catch { status.textContent='X rewards paid and verified. Refresh Rewards to update the list.'; }
    } catch(error) {
      status.textContent=error.message||'V3 X payout is unavailable.';
      if(error?.code===WALLET_CLAIM_PENDING)progress.pending(error.message);
      else progress.fail(error.message||'V3 X payout is unavailable.');
    }
    finally { progress.stop();button.textContent=idleLabel;button.disabled=false;appState.syncXClaimFlow(); }
  }

  return { renderXClaimSummary, loadXIdentity, refreshXClaims, refreshWalletClaimPanels, submitV3XClaim };
}
