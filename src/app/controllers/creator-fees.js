import {creatorPayoutActions,creatorActionPath,approveCreatorPayoutBatch} from '../../features/fees/creator-payout-actions.js';
import {claimCreatorFees,claimCreatorFeesBatch} from '../../features/fees/claim-creator-fees.js';
import {walletPayingRequest} from '../../features/shared/wallet-claim.js';
// Dependencies and mutable application state are read live through appState.
export function createCreatorFeesController(appState) {
  // app-source: 901
  function coinFeeSol(value) {
    try {
      const amount = BigInt(value);
      if (amount < 0n) return '—';
      const whole = amount / 1_000_000_000n;
      const fraction = String(amount % 1_000_000_000n).padStart(9, '0').replace(/0+$/, '');
      return `${whole}${fraction ? `.${fraction}` : ''} SOL`;
    } catch { return '—'; }
  }
  // app-source-end

  // app-source: 905
  function renderCoinSummary(){
    return appState.renderCoinSummaryView({ paymentHistoryEvidence: appState.paymentHistoryEvidence, coinSummaryLaunch: appState.coinSummaryLaunch, coinSummaryLedgerMint: appState.coinSummaryLedgerMint, currentCoinFeeOverview: appState.currentCoinFeeOverview, coinMarketActivity: appState.coinMarketActivity, coinSolUsdPrice: appState.coinSolUsdPrice, coinSolUsdValues: appState.coinSolUsdValues, EXPLORE_CLUSTER: appState.EXPLORE_CLUSTER }, { getCoinMintAddress: appState.getCoinMintAddress });
  }
  // app-source-end

  // app-source: 906
  function renderCoinFeeDashboard(overview = null) {
    appState.currentCoinFeeOverview = overview;
    appState.renderCoinSummary();
    const root = document.querySelector('#coin-fee-dashboard');
    if (!root) return;
    const owned = Boolean(overview?.available && overview.scope === 'per-mint-v3'
      && appState.connectedWalletAddress && overview.creatorWallet === appState.connectedWalletAddress);
    root.hidden = !owned;
    root.replaceChildren();
    if (!owned) return;
    const collections = Array.isArray(overview.collections) ? overview.collections : [];
    if (!collections.length) {
      const note = document.createElement('p');
      note.textContent = 'No finalized V3 collection is ready for settlement.';
      root.append(note);
      return;
    }
    const signingWallet = Boolean(appState.wallet && !appState.wallet.readOnly
      && typeof appState.wallet.signTransaction === 'function');
    const batch=[];
    for (const row of collections) {
      const section = document.createElement('section'); section.className = 'coin-creator-claim';
      const summary = document.createElement('div');
      const title = document.createElement('span'); title.textContent = 'V3 collected creator fees';
      const amount = document.createElement('strong'); amount.textContent = appState.coinFeeSol(row.amountLamports);
      const detail = document.createElement('small');
      detail.textContent = row.settlement === 'finalized' && row.allocationPlan?.status !== 'allocated-not-funded'
        ? 'Finalized settlement needs allocation reconciliation before funding.'
        : row.settlement === 'finalized'
        ? overview.automaticDisbursementEnabled
          ? 'Categories settled. Claim your creator fees below. Holder and bonus funding is automatic; buybacks follow their verified trigger.'
          : 'Categories settled on Devnet. The buyback vault spends each time it reaches 5 SOL; other shares are paid from each coin’s collected fees.'
        : overview.automaticSettlementEnabled
        ? 'Fixed-policy settlement is queued for the keeper. Funding and payouts are separate.'
        : 'Settlement requires the launch creator to review and sign the V3 transaction.';
      summary.append(title, amount, detail); section.append(summary);
      const actions = row.settlement === 'finalized' && row.allocationPlan?.status === 'allocated-not-funded'
        ? [...(overview.automaticDisbursementEnabled?[]:[['community-funding','communityFunding','Fund community allocation'],
          ['holder-reward-funding','holderRewardFunding','Fund holder rewards'],
          ['creator-reward-funding','creatorRewardFunding','Fund X reward'],
          ]),['creator-wallet-payout','creatorWalletPayout','Claim creator fees']]
        : row.settlement === 'finalized' || overview.automaticSettlementEnabled
          ? [] : [['settlement','settlement','Approve V3 settlement']];
      for (const [path, gate, label] of actions) {
        const button = document.createElement('button'); button.type = 'button';
        button.textContent = row[gate] === 'finalized' ? `${label} · finalized` : label;
        if(row[gate]==='verification-pending')button.textContent=`Check pending ${label.toLowerCase()}`;
        let payable = true;
        if (path !== 'settlement') {
          try {
            const plan = row.allocationPlan;
            const amount = path === 'community-funding' ? BigInt(plan.protocol.communityLamports)
              : path === 'buyback' ? BigInt(plan.protocol.buybackLamports)
              : path === 'holder-reward-funding' ? BigInt(plan.creatorDirected.holderLamports)
              : path === 'creator-reward-funding' ? BigInt(plan.creatorDirected.xLamports)
                : BigInt(plan.creatorDirected.walletLamports);
            payable = amount > 0n;
          } catch { payable = false; }
        }
        if (!payable && ['holder-reward-funding','creator-reward-funding'].includes(path))
          button.textContent = path === 'holder-reward-funding' ? 'No holder allocation for this collection' : 'No X allocation for this collection';
        button.disabled = !(path==='creator-wallet-payout'?Boolean(appState.wallet):signingWallet) || overview.gates?.[gate] !== true
          || row[gate] === 'finalized' || !payable;
        if (!button.disabled) button.onclick = () => { void requestV3FeeAction(button, path, row.signature); };
        section.append(button);
      }
      for(const action of overview.automaticDisbursementEnabled ? [] : creatorPayoutActions(row).filter(item=>!item.action.startsWith('referral-payout'))) {
        const extra=!['community-funding','holder-reward-funding','creator-reward-funding','creator-wallet-payout'].includes(action.action);
        const payable=/^[1-9]\d*$/.test(String(action.amount));
        const enabled=signingWallet&&overview.gates?.[action.gate]===true&&!action.finalized&&payable;
        if(enabled&&action.action!=='creator-wallet-payout')batch.push({...action,source:row.signature});
        if(!extra||!payable&&!action.finalized)continue;
        const button=document.createElement('button');button.type='button';
        button.textContent=action.finalized?`${action.label} · finalized`:action.label;
        const status=action.action.startsWith('referral-payout/')?row.referralPayouts?.[Number(action.action.split('/')[1])-1]:row[action.gate];
        if(status==='verification-pending')button.textContent=`Check pending ${action.label.toLowerCase()}`;
        button.disabled=!enabled;
        if(enabled)button.onclick=()=>{void requestV3FeeAction(button,action.action,row.signature);};
        section.append(button);
      }
      root.append(section);
    }
    // One transaction pays every payable collection of this token to the creator wallet.
    const claimable=collections.filter(row=>row.settlement==='finalized'&&row.allocationPlan?.status==='allocated-not-funded'
      &&/^[1-9]\d*$/.test(String(row.allocationPlan?.creatorDirected?.walletLamports||''))&&!['finalized','verification-pending'].includes(row.creatorWalletPayout));
    if(claimable.length>1&&appState.wallet&&overview.gates?.creatorWalletPayout===true){
      const total=claimable.reduce((sum,row)=>sum+BigInt(row.allocationPlan.creatorDirected.walletLamports),0n);
      const button=document.createElement('button');button.type='button';
      button.textContent=`Claim all creator fees (${claimable.length} collections, one transaction)`;
      button.title=`${total} lamports`;
      button.onclick=()=>{void requestCreatorBatchClaim(button);};root.prepend(button);
    }
    if(batch.length>1&&typeof appState.wallet?.signAllTransactions==='function'){
      const button=document.createElement('button');button.type='button';
      button.textContent=`Review and approve next ${Math.min(3,batch.length)} payouts`;
      button.onclick=()=>{void approveCreatorPayoutBatch(appState,button,batch);};root.append(button);
    }
  }
  // app-source-end

  async function requestCreatorBatchClaim(button, mint = appState.getCoinMintAddress()) {
    const session = appState.captureWalletSession();
    const overview = appState.currentCoinFeeOverview;
    if (!session || !mint || overview?.scope !== 'per-mint-v3' || session.address !== overview.creatorWallet
      || appState.creatorClaimsInFlight.has(mint)) return;
    appState.creatorClaimsInFlight.add(mint);
    const label = button.textContent;
    try {
      button.disabled = true; button.textContent = 'Claiming creator fees…';
      const proof = await claimCreatorFeesBatch({ session, mint, ensureSession:s => appState.walletSignIn.ensure(s),
        assertCurrent:s => appState.assertWalletSessionCurrent(s), request:walletPayingRequest(appState, session) });
      appState.showToast(proof.status === 'finalized' ? `Creator fees paid for ${proof.collections.length} collections.`
        : 'Creator fee payment is pending verification. Check this claim again.');
      const updated = await appState.apiRequest(`/api/tokens/${encodeURIComponent(mint)}/fee-activity`);
      appState.assertWalletSessionCurrent(session);
      if (appState.getCoinMintAddress() === mint && updated.available && updated.data?.mint === mint) appState.renderCoinFeeDashboard(updated.data.overview);
    } catch (error) { appState.showToast(error.message || 'Creator fee claim unavailable.'); button.textContent = label; button.disabled = false; }
    finally { appState.creatorClaimsInFlight.delete(mint); }
  }

  // app-source: 909
  async function requestV3FeeAction(button, action, collectionSignature, mint = appState.getCoinMintAddress()) {
    const session = appState.captureWalletSession();
    const overview = appState.currentCoinFeeOverview;
    if (!session || !mint || overview?.scope !== 'per-mint-v3'
      || session.address !== overview.creatorWallet || appState.creatorClaimsInFlight.has(mint)) return;
    if (action!=='creator-wallet-payout'&&(session.provider.readOnly || typeof session.provider.signTransaction !== 'function')) {
      appState.showToast('Open the launch creator wallet to approve this V3 transaction.'); return;
    }
    const collection = overview.collections?.find(row => row.signature === collectionSignature);
    const gate = { settlement:'settlement', 'community-funding':'communityFunding',
      'holder-reward-funding':'holderRewardFunding', 'creator-reward-funding':'creatorRewardFunding', 'creator-wallet-payout':'creatorWalletPayout',
      'operations-payout':'operationsPayout','referral-payout':'referralPayout' }[action.split('/')[0]];
    if (!collection || !gate || overview.gates?.[gate] !== true) return;
    appState.creatorClaimsInFlight.add(mint);
    const originalLabel = button.textContent;
    try {
      button.disabled = true;
      if(action==='creator-wallet-payout'){
        button.textContent='Claiming creator fees…';
        const proof=await claimCreatorFees({session,mint,collectionSignature,amountLamports:collection.allocationPlan?.creatorDirected?.walletLamports,
          ensureSession:s=>appState.walletSignIn.ensure(s),assertCurrent:s=>appState.assertWalletSessionCurrent(s),request:walletPayingRequest(appState,session)});
        collection.creatorWalletPayout=proof.status;
        collection.creatorWalletPayoutSignature=proof.signature;
        if(proof.status==='verification-pending'){
          button.textContent='Check pending creator fees';button.disabled=false;
          appState.showToast('Creator fee payment is pending verification. Check this claim again.');
        }else appState.showToast('Creator fees paid.');
        const updated=await appState.apiRequest(`/api/tokens/${encodeURIComponent(mint)}/fee-activity`);
        appState.assertWalletSessionCurrent(session);
        if(appState.getCoinMintAddress()===mint&&updated.available&&updated.data?.mint===mint)appState.renderCoinFeeDashboard(updated.data.overview);
        return;
      }
      button.textContent = 'Reviewing V3 transaction…';
      const path = creatorActionPath(mint,collectionSignature,action);
      const prepared = await appState.apiRequest(path, { method:'POST', body:{} });
      appState.assertWalletSessionCurrent(session);
      if (prepared.data?.status === 'finalized') {
        appState.showToast('This V3 allocation is already finalized.'); return;
      }
      if (prepared.data?.status !== 'awaiting-creator-signature'
        || prepared.data.mint !== mint || prepared.data.collectionSignature !== collectionSignature
        || !prepared.data.transaction) throw new Error('V3 transaction review is unavailable.');
      if (action === 'settlement' && prepared.data.creatorWallet !== session.address)
        throw new Error('The V3 settlement creator wallet changed.');
      if (action !== 'settlement' && !prepared.data.recipient)
        throw new Error('The V3 funding recipient is unavailable.');
      button.textContent = 'Waiting for creator wallet…';
      const { Transaction } = await appState.getSolana();
      const transaction = Transaction.from(appState.base64ToBytes(prepared.data.transaction));
      const signed = await session.provider.signTransaction(transaction);
      appState.assertWalletSessionCurrent(session);
      button.textContent = 'Verifying finalized Devnet transaction…';
      const result = await appState.apiRequest(path, { method:'POST', body:{
        creatorSignedTransaction:appState.bytesToBase64(signed.serialize({
          requireAllSignatures:false, verifySignatures:false })) } });
      appState.assertWalletSessionCurrent(session);
      if (result.data?.status !== 'finalized') throw new Error('V3 transaction outcome is uncertain. Refresh before signing again.');
      appState.showToast('V3 transaction finalized on Devnet.');
      const updated = await appState.apiRequest(`/api/tokens/${encodeURIComponent(mint)}/fee-activity`);
      appState.assertWalletSessionCurrent(session);
      if (appState.getCoinMintAddress() === mint && updated.available && updated.data?.mint === mint)
        appState.renderCoinFeeDashboard(updated.data.overview);
    } catch (error) {
      appState.showToast(`V3 transaction: ${error.message}`);
      if (button.isConnected) { button.disabled = false; button.textContent = originalLabel; }
    } finally { appState.creatorClaimsInFlight.delete(mint); }
  }
  // app-source-end

  return { coinFeeSol, renderCoinSummary, renderCoinFeeDashboard, requestV3FeeAction };
}
