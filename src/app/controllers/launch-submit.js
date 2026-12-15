import { readDeveloperLockSeconds } from '../../../developer-lock-period.js';
import {savedFeeAllocationCopy} from '../../features/fees/fee-policy-copy.js';
import {promotionContentState} from '../../features/launch/promotion-requirements.js';
import { refreshServiceFees } from '../../features/fees/service-fees-client.js';
import { readLaunchAgencySelection } from '../../features/marketing/agency-selection.js';
import { showLaunchSuccess } from '../../features/launch/success-dialog.js';
import {createLaunchRecoveryRecorder} from '../../../launch-recovery-outcome.js';
import {pendingLaunchReceipts,custodyLaunchNeedsRecovery} from '../../../launch-journal.js';
import {finishLaunchRegistration} from '../../features/launch/registration.js';

// Dependencies and mutable application state are read live through appState.
export function createLaunchSubmitController(appState) {
  // app-source: 662
  async function launchToken(){
    if (appState.launchSubmitting) return;
    // Paired with: the token the coin's Pump curve is quoted in (empty = SOL).
    const { readLaunchPair } = await import('../../features/launch/launch-pair-field.js');
    // Launch-only Solana modules load when a launch starts, not with every page.
    const { deriveMintRouterV3 } = await import('../../../mint-router-v3.js');
    const pair = readLaunchPair();
    const quoteMint = pair?.quoteMint || '';
    const agencySelection=readLaunchAgencySelection(appState.getLaunchBurnPolicy());
    if (agencySelection.length&&!appState.feeRouterState?.v3FeeRouter?.agency) {
      appState.setLaunchStatus('AI agency launch is unavailable until its dedicated V3 fee budget and executors are verified. No transaction was sent.', true);
      return;
    }
    if (appState.APP_CLUSTER !== 'devnet') {
      appState.setLaunchStatus('Coin launching is unavailable in this workspace.', true);
      return;
    }
    const content=promotionContentState(appState.getLaunchBurnPolicy());
    if(!content.valid){appState.setLaunchStatus(content.message,true);return;}
    if (!appState.wallet) { await appState.connectWallet(); if (!appState.wallet) return; }
    const session = appState.captureWalletSession();
    if (!session || !appState.canSignTransactions(session.provider)) { appState.setLaunchStatus('Open this app inside a signing wallet to launch.', true); return; }
    const name = document.querySelector('#token-name').value.trim(); const symbol = document.querySelector('#token-symbol').value.trim().toUpperCase(); const supply = Number(document.querySelector('#token-supply').value); const decimals = Number(document.querySelector('#token-decimals').value);
    const metadataPreview = appState.getLaunchMetadataPreview();
    const communityTokens = appState.getCommunityAirdropTokens();
    const communityAllocation = appState.getCommunityAllocationPercent();
    const xRecipient = appState.normalizeXHandle(document.querySelector('#x-recipient').value);
    const fundedMint = appState.getFundedMintAddress();
    const launchBurn = appState.getLaunchBurnPolicy();
    const launchBurnValidation = appState.validateLaunchBurnPolicy(launchBurn);
    const feeDistributionInput = appState.getFeeDistributionInputs();
    const feeDistribution = appState.validateFeeDistribution(feeDistributionInput);
    if (!document.querySelector('#terms-agree').checked) { appState.setLaunchStatus('Agree to the Terms of Use before launching.', true); return; }
    if (!name || !/^[A-Z0-9]{1,10}$/.test(symbol) || !Number.isFinite(supply) || supply < 1 || decimals < 0 || decimals > 9) { appState.setLaunchStatus('Enter a valid name and a 1–10 character ticker using letters or numbers.', true); return; }
    const invalidSocial = appState.invalidLaunchSocial();
    if (invalidSocial) { const details = invalidSocial.closest('details'); if (details) details.open = true; invalidSocial.reportValidity(); appState.setLaunchStatus(invalidSocial.validationMessage, true); return; }
    if (!Number.isSafeInteger(communityTokens) || communityTokens < appState.MIN_COMMUNITY_AIRDROP_TOKENS || communityTokens > appState.MAX_COMMUNITY_AIRDROP_TOKENS || !Number.isFinite(communityAllocation)) { appState.setLaunchStatus('Community airdrop must be between 30,000,000 and 500,000,000 tokens.', true); return; }
     if (feeDistributionInput.solClaimPercent > 0 && !/^@[A-Za-z0-9_]{1,15}$/.test(xRecipient)) { appState.setLaunchStatus('Enter a valid X handle such as @account when X account rewards are above 0%.', true); return; }
    if (!feeDistribution.valid) { appState.setLaunchStatus('Creator fee shares must total exactly 80%. Check the wallet, holder, and X percentages.', true); return; }
    if (!launchBurnValidation.valid) { appState.setLaunchStatus('The fixed $RICH mint must be configured before a paid launch tier can be used.', true); return; }
    if (launchBurn.requiresBurn && (!appState.currentLaunchTierQuote() || launchBurn.quoteId !== appState.currentLaunchTierQuote().id)) {
      appState.setLaunchStatus('The $RICH tier quote expired or changed. Review the launch again.', true); return;
    }
    if (launchBurn.requiresBurn && !appState.launchBurnReadiness.ready) { appState.setLaunchStatus(appState.launchBurnReadiness.message, true); return; }
    if (!appState.feeRouterState.verified || !appState.feeRouterState.v3FeeRouter
      || appState.feeRouterState.scope !== 'per-mint-v3') {
      appState.setLaunchStatus('Launch blocked until every V3 fee and reward flow is verified on Devnet.', true); return;
    }
    const reviewedCost=appState.launchCostReview;
    if(!appState.freshLaunchReview(reviewedCost)){appState.setLaunchStatus('Estimate expired. Refresh the launch estimate before signing.',true);return;}
    if (appState.walletBalanceLamports == null || appState.estimatedLaunchFeeLamports == null) { appState.setLaunchStatus('Wallet balance and launch cost could not be verified. Refresh the estimate before signing.', true); return; }
    if (appState.walletBalanceLamports != null && appState.estimatedLaunchFeeLamports != null && appState.walletBalanceLamports < appState.estimatedLaunchFeeLamports) { appState.setLaunchStatus('Insufficient SOL for this launch. Fund the wallet, then refresh the balance and fee estimate before signing.', true); return; }
    document.querySelector('#launch-button').disabled = true;
    appState.launchSubmitting = true;
    appState.updateLaunchButton();
    let journalId, pilotLaunchVerified = false;
    const recovery=createLaunchRecoveryRecorder();
    try {
      const [{ submitPumpDevnetLaunch }, { devnetExplorer }] = await Promise.all([import('../../../launch-flow.js'), import('../../../launch-core.js')]);
      appState.assertWalletSessionCurrent(session);
      const pendingReferral = appState.getAppReferralAttribution();
      if (pendingReferral?.wallet === session.address && !pendingReferral.serverVerified) {
        appState.setLaunchStatus('Verifying your invite before launch…');
        await appState.syncServerReferralState({ register: false });
        appState.assertWalletSessionCurrent(session);
      }
      const creatorBuySol = appState.getCreatorBuySol();
      const developerLockSeconds = readDeveloperLockSeconds();
      if (!Number.isFinite(creatorBuySol) || creatorBuySol < 0) { appState.setLaunchStatus('Developer buy must be a valid SOL amount of zero or more.', true); return; }
      const xLinked = feeDistributionInput.solClaimPercent > 0;
      let xUserId = null;
      if (xLinked) {
        appState.setLaunchStatus('Resolving the X account to its stable user ID before signing…');
        const resolved = await appState.apiRequest(`/api/x/resolve?handle=${encodeURIComponent(xRecipient)}`);
        appState.assertWalletSessionCurrent(session);
        if (!resolved.available || !/^\d{1,24}$/.test(String(resolved.data?.id || '')) || String(resolved.data?.handle || '').toLowerCase() !== xRecipient.toLowerCase()) throw new Error('X account could not be checked. Retry before launching.');
        xUserId = resolved.data.id;
      }
      const unresolved=appState.readLaunchJournal().find(row=>row.payer===session.address&&row.name===name&&row.symbol===symbol&&(custodyLaunchNeedsRecovery(row)||pendingLaunchReceipts(row).length>0||row.state!=='completed'&&(['broadcasting','submitted','unknown','confirmed','verification-pending','registration-pending'].includes(row.state)||row.events?.some(event=>event.step==='promotion-burn'&&['broadcasting','submitted','unknown','confirmed'].includes(event.state)))));
      if(unresolved)throw new Error('An earlier launch with this name and ticker is unfinished. Use its recovery controls on this launch page or in Portfolio; do not create the coin again.');
      if(!appState.freshLaunchReview(reviewedCost))throw new Error('Estimate expired during identity lookup. Refresh and review again before signing.');
      if (launchBurn.requiresBurn && (!appState.currentLaunchTierQuote() || launchBurn.quoteId !== appState.currentLaunchTierQuote().id || launchBurn.amountTokens !== appState.currentLaunchTierQuote().amountTokens))
        throw new Error('The $RICH tier quote expired before signing. Review the launch again.');
      const configuredV3=appState.feeRouterState.v3FeeRouter;
      const v3FeeRouter={...configuredV3,...(configuredV3.agency?{agency:{...configuredV3.agency,selectedAgents:agencySelection}}:{})};
      const liveV3 = await appState.apiRequest('/api/v3-launch-config');
      appState.assertWalletSessionCurrent(session);
      if (!liveV3.available || liveV3.data?.ready !== true
        || liveV3.data.programId !== v3FeeRouter.programId
        || liveV3.data.initialAuthority !== v3FeeRouter.initialAuthority
        || JSON.stringify(liveV3.data.protocolSplit) !== JSON.stringify(v3FeeRouter.split)
        || JSON.stringify(liveV3.data.atomicLaunchV1?.enabled===true?liveV3.data.atomicLaunchV1:null)!==JSON.stringify(v3FeeRouter.atomicLaunchV1||null)
        || JSON.stringify(liveV3.data.generationAdmission||null)!==JSON.stringify(v3FeeRouter.generationAdmission||null)
        ||JSON.stringify(liveV3.data.agency)!==JSON.stringify(configuredV3.agency)) {
        throw new Error('V3 launch readiness changed. Refresh the router check and estimate; no transaction was sent.');
      }
      if(configuredV3.standardLaunch===true){
        if(liveV3.data.standardLaunch!==true||quoteMint||(creatorBuySol>0&&(!liveV3.data.reserve?.developerTokenLock?.ready||JSON.stringify(liveV3.data.reserve)!==JSON.stringify(configuredV3.reserve)))||launchBurn.requiresBurn||xLinked)
          throw Error('Private Standard launch requires verified SOL escrow and excludes promotion and X allocation.');
        const {submitCustodyStandardLaunch}=await import('../../features/launch/custody-standard.js');
        journalId=crypto.randomUUID();
        const completed=await submitCustodyStandardLaunch(appState,{session,config:liveV3.data,journalId,reviewedCost,estimate:appState.launchServiceQuote,
          input:{name,symbol,supply,decimals,communityAllocation,feeShares:feeDistributionInput,quoteMint:quoteMint||null,initialBuySol:creatorBuySol,developerLockSeconds,requiresBurn:launchBurn.requiresBurn},
          onStatus:message=>{if(appState.isWalletSessionCurrent(session))appState.setLaunchStatus(message);}});
        pilotLaunchVerified=true;appState.emitPilotSignal('launch-confirmed');
        const {mint,signature}=completed.policy;
        appState.setLaunchLinks(`Launch verified ✓\n${name} (${symbol}) is confirmed and registered.`,[
          {label:'Open token page →',href:`/token/${encodeURIComponent(mint)}`},
          {label:'View Solana receipt ↗',href:devnetExplorer(`tx/${signature}`)},
        ]);
        appState.showToast(`${symbol} launched and listed in Explore`);
        appState.refreshWalletBalance();
        void Promise.allSettled([appState.loadOnchainExploreData(),appState.loadVerifiedLaunchPolicies()]);
        showLaunchSuccess({mint,name,symbol,signature,registered:true});return;
      }
      const fees = await refreshServiceFees(appState);
      if(!appState.launchServiceQuote || appState.launchServiceQuote.policyHash!==fees.hash || Date.parse(appState.launchServiceQuote.expiresAt)<=Date.now()+30000)throw new Error('Launch service fees changed or quote expired. Refresh the estimate before signing.');
      const reserveConfig = await appState.getLaunchReserveConfig();
      appState.assertWalletSessionCurrent(session);
      if (launchBurn.requiresBurn && (!appState.currentLaunchTierQuote() || launchBurn.quoteId !== appState.currentLaunchTierQuote().id))
        throw new Error('The $RICH tier quote expired before signing. Review the launch again.');
      journalId=crypto.randomUUID();appState.recordLaunchEvent(journalId,{state:'prepared',name,symbol,payer:session.address,cluster:'devnet'});
      appState.emitPilotSignal('launch-submission-started');
      // Retain the same generation on the recovery draft and the confirmed coin.
      // Paired launches have their own setup and must not enter this handoff.
      const vaultSetup=liveV3.data.generationAdmission&&!quoteMint
        ? {rewardVaultSetup:{...liveV3.data.generationAdmission}} : {};
      let recoveryMint = null;
      const recordAndSaveRecovery = async event => {
        await recovery.record(event);
        const row = appState.recordLaunchEvent(journalId, event);
        if (event.state === 'prepared' && event.mint && !event.policyAuthorization) {
          recoveryMint = event.mint;
          const routeAddress = deriveMintRouterV3(v3FeeRouter.programId, recoveryMint).address.toBase58();
          const draft = {
            chain:'solana', cluster:'devnet', mint:recoveryMint,...vaultSetup,
            creatorWallet:session.address, name, symbol, communityAllocation,
            ...(xLinked?{xUserId}:{}),
            ...(creatorBuySol>0?{developerLockSeconds}:{}),
            feeDistribution:appState.buildFeeDistributionPolicy({ ...feeDistributionInput,
              feeRouterAddress:routeAddress }, { fundedSplit:v3FeeRouter.split }),
            pumpFeeRoute:{ scope:'per-mint-v3', router:routeAddress,
              programId:v3FeeRouter.programId, initialAuthority:v3FeeRouter.initialAuthority,
              protocolSplit:v3FeeRouter.split },
            ...(v3FeeRouter.agency ? { marketingAgency:v3FeeRouter.agency } : {}),
            ...(launchBurn.requiresBurn ? { creatorLaunchBurn:{ tier:launchBurn.tier,
              amountTokens:launchBurn.amountTokens, fundedMint:launchBurn.fundedMint,
              quoteId:launchBurn.quoteId } } : {}),
            launchServiceFee:{ quoteId:appState.launchServiceQuote.id,
              policyHash:appState.launchServiceQuote.policyHash,
              amountLamports:appState.launchServiceQuote.amountLamports,
              recipient:appState.launchServiceQuote.recipient },
          };
          // Save before any broadcast so a confirmed mint remains registerable
          // if a later RPC verification fails or the page closes.
          localStorage.setItem(`funded.launch.${recoveryMint}`, JSON.stringify(draft));
        }
        if(event.step==='atomic-authorization'&&event.policyAuthorization&&recoveryMint){
          const key=`funded.launch.${recoveryMint}`;
          const draft=JSON.parse(localStorage.getItem(key)||'null');
          if(!draft||draft.mint!==event.mint)throw Error('Atomic launch recovery draft is missing. No transaction will be sent.');
          draft.policyAuthorization=event.policyAuthorization;
          localStorage.setItem(key,JSON.stringify(draft));
        }
        if (event.step === 'promotion-burn' && event.signature && recoveryMint) {
          const key = `funded.launch.${recoveryMint}`;
          const draft = JSON.parse(localStorage.getItem(key) || 'null');
          if (!draft?.creatorLaunchBurn) throw Error('Promotion recovery draft is missing. No further transaction will be sent.');
          draft.creatorLaunchBurn.receipt = { signature:event.signature, atomicWithPumpLaunch:false };
          localStorage.setItem(key, JSON.stringify(draft));
        }
        if (event.state === 'verification-pending' && event.signature && recoveryMint) {
          const key = `funded.launch.${recoveryMint}`;
          const draft = JSON.parse(localStorage.getItem(key) || 'null');
          if (!draft || draft.mint !== recoveryMint) throw new Error('Launch recovery draft is missing. Check the confirmed transaction before another launch.');
          draft.signature = event.signature;
          draft.pumpFeeRoute.transaction = event.signature;
          if(draft.policyAuthorization&&draft.creatorLaunchBurn)draft.creatorLaunchBurn.receipt={signature:event.signature,atomicWithPumpLaunch:true};
          localStorage.setItem(key, JSON.stringify(draft));
        }
        return row;
      };
      const result = await submitPumpDevnetLaunch({ cluster: appState.APP_CLUSTER, connection: appState.connection, provider: session.provider, payer: session.provider.publicKey, input: { name, symbol, supply, decimals, initialBuySol: creatorBuySol, developerLockSeconds, reserveTokens:communityTokens, maxInitialBuyLamports:quoteMint ? null : reviewedCost.buyMaximum, feeShares:feeDistributionInput, quoteMint: quoteMint || null, quoteSymbol: pair?.quoteSymbol, quoteDecimals: pair?.quoteDecimals }, prepareMetadata: input => appState.prepareLaunchMetadata({...input,generationDescriptor:liveV3.data.generationAdmission}, session),
        prepareLaunchPolicy:({mint})=>{appState.assertWalletSessionCurrent(session);const draft=JSON.parse(localStorage.getItem(`funded.launch.${mint}`)||'null');if(!draft||draft.mint!==mint||draft.creatorWallet!==session.address)throw Error('Launch authorization recovery draft is missing. No transaction was signed.');return draft;},
        routerCosign:async({message,mint})=>{appState.assertWalletSessionCurrent(session);
          const reply=await appState.apiRequest('/api/launch-router-cosign',{method:'POST',body:{message:btoa(String.fromCharCode(...message)),mint}});
          return Uint8Array.from(atob(String(reply.signature||'')),character=>character.charCodeAt(0));},
        feeRouterProgramId: reserveConfig.programId, useMintRouter: true, v3FeeRouter, launchBurn, launchServiceQuote:appState.launchServiceQuote, reserveConfig, assertWalletCurrent: () => appState.assertWalletSessionCurrent(session), onJournal:recordAndSaveRecovery, onStatus: message => { if (appState.isWalletSessionCurrent(session)) appState.setLaunchStatus(message); } });
      const routeAddress = result.feeRouter.toBase58();
      const routeState = { ...deriveMintRouterV3(v3FeeRouter.programId, result.mint.publicKey),
        address:routeAddress, scope:'per-mint-v3',agencyPolicy:Boolean(v3FeeRouter.agency) };
      const launchPolicy = {
        chain: 'solana',
        cluster: 'devnet',
        launchpad: 'pump',
        mint: result.mint.publicKey.toBase58(),
        creatorWallet: session.address,
        signature: result.signature,
        ...(result.policyAuthorization?{policyAuthorization:result.policyAuthorization}:{}),
        ...(creatorBuySol>0?{developerLockSeconds}:{}),
        ...(result.developerBuySignature?{developerBuySignature:result.developerBuySignature}:{}),
        name: result.name,
        symbol: result.symbol,
        metadataUri: result.metadataUri,
        metadataPreview,
        supply,
        decimals,
        initialBuy: result.initialBuy ? { percent: result.initialBuy.percent, amountTokens: result.initialBuy.amountTokens, developerAmountTokens:result.initialBuy.developerAmountTokens,
          amountBaseUnits: result.initialBuy.amountBaseUnits.toString(), solAmountLamports: result.initialBuy.solAmountLamports.toString() } : null,
        communityAllocation,
        communityAirdrop: appState.fundedCommunityAirdropPolicy({ allocationPercent: communityAllocation, supply, receipt:result.reserveReceipt }),
        launchReserve: { ...appState.buildLaunchReservePlan({ allocationPercent: communityAllocation, supply, mintAddress: result.mint.publicKey.toBase58() }),
          atomic:true, instructions:['Pump createV2', 'Pump buy', 'Create vault token account', 'TransferChecked'],
          onChainStatus:'funded', fundingSignature:result.signature, vault:result.reserveReceipt.vault },
        reserveReceipt:result.reserveReceipt,
        revenueBuyback: appState.buildBuybackPolicy({ fundedMint: fundedMint || null }),
        creatorLaunchBurn: {
          ...launchBurn,
          status: result.launchBurnReceipt ? 'verified' : 'not-required',
          receipt: result.launchBurnReceipt,
        },
        launchServiceFee:{quoteId:appState.launchServiceQuote.id,policyHash:appState.launchServiceQuote.policyHash,amountLamports:appState.launchServiceQuote.amountLamports,recipient:appState.launchServiceQuote.recipient},
        fundedTokenMint: fundedMint || null,
        feeRouter: await appState.buildFeeRouterPolicy(routeState),
        feeDistribution: appState.buildFeeDistributionPolicy({ ...feeDistributionInput, feeRouterAddress: routeAddress },{fundedSplit:v3FeeRouter.split}),
        ...(v3FeeRouter.agency?{marketingAgency:v3FeeRouter.agency}:{}),
        ...(xLinked ? { xUserId } : {}),
         solClaim: appState.buildSolClaimPolicy({ handle: xRecipient, percent: feeDistributionInput.solClaimPercent, feeRouterAddress: routeAddress }),
        revenueModel: {
          fundedPercentOfCreatorFees: appState.APP_ECONOMICS.fundedSharePercent,
          creatorConfigurablePercent: appState.APP_ECONOMICS.creatorSharePercent,
          operationsPercentOfFundedRevenue: appState.APP_ECONOMICS.operationsRateOfFundedRevenue,
          operationsEffectivePercentOfCreatorFees: appState.APP_ECONOMICS.operationsEffectivePercent,
          referralNetworkPercentOfFundedRevenue: appState.APP_ECONOMICS.appReferralRateOfFundedRevenue,
          referralNetworkEffectivePercentOfCreatorFees: appState.APP_ECONOMICS.appReferralEffectivePercent,
          referralLevels: appState.APP_ECONOMICS.appReferralLevels,
          communityPercentOfFundedRevenue: appState.APP_ECONOMICS.communityRateOfFundedRevenue,
          communityEffectivePercentOfCreatorFees: appState.APP_ECONOMICS.communityEffectivePercent,
          buybackPercentOfFundedRevenue: appState.APP_ECONOMICS.buybackRateOfFundedRevenue,
          buybackEffectivePercentOfCreatorFees: appState.APP_ECONOMICS.buybackEffectivePercent,
          status: 'v3-pump-route-verified-settlement-pending',
        },
        pumpFeeRoute: {
          percent: 100,
          router: routeAddress,
          scope: 'per-mint-v3',
          programId:v3FeeRouter.programId,
          initialAuthority:v3FeeRouter.initialAuthority,
          protocolSplit:v3FeeRouter.split,
          pumpCreator: result.feeRoute.creator,
          userHasCreatorFeeAuthority: result.feeRoute.userHasCreatorFeeAuthority,
          verified: result.feeRoute.verified,
          transaction: result.signature,
        },
        createdAt: new Date().toISOString(),
      };
      Object.assign(launchPolicy,vaultSetup);
      localStorage.setItem(`funded.launch.${launchPolicy.mint}`, JSON.stringify(launchPolicy));
      if (appState.isWalletSessionCurrent(session)) appState.renderCreatorLaunches();
      let persistedLaunch = { available: false };
      appState.recordLaunchEvent(journalId,{state:'registration-pending',signature:result.signature});
      try {
        persistedLaunch = await finishLaunchRegistration(appState,{policy:launchPolicy,session,journalId});
        pilotLaunchVerified = appState.verifiedPilotLaunchRegistration(persistedLaunch, launchPolicy.mint);
        if (pilotLaunchVerified) appState.emitPilotSignal('launch-confirmed');
      } catch (policyError) {
        appState.recordLaunchEvent(journalId,{state:'registration-pending',signature:result.signature,message:policyError.message});
        appState.emitPilotSignal('launch-registration-pending');
        if (appState.isWalletSessionCurrent(session)) appState.setLaunchLinks(`Coin created; registration needs attention. ${policyError.message}\nFinish registration below. Do not create or pay for this coin again.`,[
          {label:'Check the confirmed launch on Explorer ↗',href:devnetExplorer(`tx/${result.signature}`)},
        ],true);
        appState.refreshWalletBalance();
        return;
      }
      if (!appState.verifiedPilotLaunchRegistration(persistedLaunch, launchPolicy.mint)) appState.emitPilotSignal('launch-registration-pending');
      const tradeMint = document.querySelector('#trade-mint');
      if (tradeMint) tradeMint.value = launchPolicy.mint;
      await Promise.allSettled([appState.loadOnchainExploreData(),appState.loadVerifiedLaunchPolicies()]);
      if (appState.isWalletSessionCurrent(session)) appState.updateOnboardingProgress();
      if (!appState.isWalletSessionCurrent(session)) { appState.showToast(`${result.symbol} launched from ${session.address.slice(0, 4)}… while wallet account changed. Check your launch history.`); return; }
      const burnReceipt = result.launchBurnReceipt;
      const burnSummary = burnReceipt
        ? ` · ${appState.formatLaunchBurnAmount(burnReceipt.amountTokens)} $RICH burned ${burnReceipt.atomicWithPumpLaunch ? 'atomically' : 'in a separately confirmed transaction'}`
        : '';
      const developerBuyPending=result.developerBuyRecovery?.broadcastAttempted&&result.developerBuyRecovery.outcome!=='finalized-failure';
      const developerBuySummary=result.developerBuyError
        ? `\nDeveloper buy: ${developerBuyPending?'receipt verification required. Do not buy again until its outcome is known.':result.developerBuyError}` : '';
      const launchLinks = [
        { label: burnReceipt?.atomicWithPumpLaunch ? 'Verify launch and burn on Explorer ↗' : 'Verify fee owner on Explorer ↗', href: devnetExplorer(`tx/${result.signature}`) },
        ...(developerBuyPending&&result.developerBuyRecovery.signature?[{label:'Verify developer buy on Explorer ↗',href:devnetExplorer(`tx/${result.developerBuyRecovery.signature}`)}]:[]),
        ...(burnReceipt && !burnReceipt.atomicWithPumpLaunch ? [{ label: 'Verify separate $RICH burn on Explorer ↗', href: devnetExplorer(`tx/${burnReceipt.signature}`) }] : []),
        { label: 'View mint on Explorer ↗', href: devnetExplorer(`address/${result.mint.publicKey.toBase58()}`) },
        { label: 'Open My launches →', href: '#my-launches' },
        { label: 'Review this coin’s migration airdrop →', href: `/?airdropMint=${launchPolicy.mint}#airdrops` },
      ];
      appState.setLaunchLinks(`Launch verified ✓\n${result.name} (${result.symbol}) is confirmed on Solana.\nMint: ${result.mint.publicKey.toBase58()}\nLaunch tier: ${launchBurn.label}${burnSummary}${developerBuySummary}\nSettlement policy: 80% creator-directed · ${savedFeeAllocationCopy(launchPolicy.feeDistribution)}${feeDistributionInput.solClaimPercent > 0 ? `\nSOL claim recipient: ${xRecipient}` : ''}`, launchLinks, false, xRecipient);
      document.querySelector('#launch-status').classList.add('launch-complete');
      appState.showToast(persistedLaunch.available ? `${result.symbol} launched and listed in Explore` : `${result.symbol} launched on-chain; Explore listing is pending API verification`); appState.renderAirdropClaims(); appState.refreshWalletBalance();
      showLaunchSuccess({mint:launchPolicy.mint,name:result.name,symbol:result.symbol,signature:result.signature,registered:persistedLaunch.available});
    } catch (error) {
      error=recovery.failure(error);
      let saved=appState.readLaunchJournal().find(row=>row.id===journalId);
      if(journalId&&saved?.state==='prepared'){
        try{saved=appState.recordLaunchEvent(journalId,{state:'failed',message:error.message});}catch{/* Preserve the original execution outcome when storage is unavailable. */}
      }
      const needsRecovery=Boolean(error.launchRecovery?.broadcastAttempted||saved&&(saved.signature||saved.events?.some(event=>event.signature||['broadcasting','submitted','confirmed','verification-pending','registration-pending','unknown'].includes(event.state))));
      if (!pilotLaunchVerified) appState.emitPilotSignal(appState.pilotInterruptedSignal('launch', error, needsRecovery));
      if (appState.isWalletSessionCurrent(session)) {
        const message = `Launch stopped: ${error.message}${needsRecovery ? ' A transaction may have reached Solana. Check its receipt before attempting another launch.' : ' No transaction was sent; correct the issue and retry.'}`;
        const recoverySignature=error.launchRecovery?.signature||saved?.signature;
        if (needsRecovery && recoverySignature) {
          appState.setLaunchLinks(message, [{ label: 'Check transaction on Solana Explorer ↗', href: appState.exploreExplorer(`tx/${encodeURIComponent(recoverySignature)}`) }], true);
        } else appState.setLaunchStatus(message, true);
      }
    } finally { appState.launchSubmitting = false; appState.updateLaunchButton(); }
  }
  // app-source-end

  return { launchToken };
}
