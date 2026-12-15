import { readDeveloperLockSeconds } from '../../../developer-lock-period.js';
import { devnetLaunchMetadataUri } from '../../../devnet-metadata.js';
import { launchEstimateRetry } from '../../features/launch/estimate-refresh.js';
import { refreshServiceFees, quoteLaunchServiceFee } from '../../features/fees/service-fees-client.js';
import {readCustodyStandardEstimate,custodyStandardEstimateInstructions} from '../../features/launch/custody-standard-estimate.js';
// Dependencies and mutable application state are read live through appState.
export function createWalletMetricsController(appState) {
  // app-source: 645
  async function refreshWalletInfo(){
    if (appState.launchSubmitting || appState.pendingLaunchReview) return;
    clearTimeout(appState.launchCostRefreshTimer);
    appState.launchCostRefreshTimer = null;
    if (!appState.wallet) { appState.setWalletMetrics(); return; }
    const session = appState.captureWalletSession();
    if (!session) { appState.setWalletMetrics(); return; }
    if (appState.launchEstimateRetry?.wallet !== session.address) appState.launchEstimateRetry = null;
    if (appState.launchEstimateRetry?.retryable && Date.now() < appState.launchEstimateRetry.nextAt) {
      appState.setWalletMetrics({ balance: appState.walletBalanceLamports, error: appState.launchEstimateRetry.reason });
      return;
    }
    const payer = session.provider.publicKey;
    const request = ++appState.metricsRequest;
    const quoteStartedAt=Date.now();
    let fetchedBalance = null;
    let balanceReadStarted = false;
    appState.setWalletMetrics({ loading: true });
    try {
      await appState.getSolana();
      // Launch transaction builders (and their Solana libraries) load with the wallet, not with every page.
      const [{ promotionBurnStep }, { developerLockLaunchInstructions }, { launchServiceFeeInstructions }] = await Promise.all([
        import('../../../launch-promotion-receipt.js'), import('../../../developer-token-lock.js'), import('../../../launch-service-fee.js')]);
      const privateStandard=appState.feeRouterState?.v3FeeRouter?.standardLaunch===true;
      const developerBuySol=appState.getCreatorBuySol(),developerLockSeconds=readDeveloperLockSeconds();
      if(privateStandard&&((developerBuySol>0&&!appState.feeRouterState.v3FeeRouter.reserve?.developerTokenLock?.ready)||appState.getLaunchBurnPolicy().requiresBurn||appState.getFeeDistributionInputs().solClaimPercent>0||document.querySelector('#launch-pair-select')?.value))
        throw Error('Private Standard launch requires verified SOL escrow and excludes promotion and X allocation.');
      const serviceQuote=privateStandard?await readCustodyStandardEstimate(appState,session)
        :await quoteLaunchServiceFee(appState,await refreshServiceFees(appState),session.address);
      appState.assertWalletSessionCurrent(session);
      balanceReadStarted = true;
      const balance = await appState.connection.getBalance(payer, 'confirmed');
      fetchedBalance = balance;
      if (request !== appState.metricsRequest || !appState.isWalletSessionCurrent(session)) return;
      appState.walletBalanceLamports = balance;
      appState.walletBalanceFetchedAt = Date.now();
      appState.renderWalletBalance();
      if (!appState.feeRouterState.verified || !appState.feeRouterState.v3FeeRouter)
        throw new Error(`V3 launch is blocked: ${appState.feeRouterState.status}.`);
      const creatorBuySol = appState.getCreatorBuySol();
      if (!document.querySelector('#launch-pair-select')?.value && creatorBuySol > 0 && Math.ceil(creatorBuySol * 1_000_000_000) >= balance) throw new Error('Insufficient SOL for the developer buy and network costs. Reduce the buy amount or add SOL.');
      const [{ PUMP_SDK, OnlinePumpSdk }, { normalizeLaunchInput },
        { getInitialBuyQuote, prepareFundedLaunchBurn,buildLaunchMintRouter },
        { buildProtectedMintRouterV3InitializeInstruction }] = await Promise.all([
        import('@pump-fun/pump-sdk'), import('../../../launch-core.js'),
        import('../../../launch-flow.js'), import('../../../mint-router-v3.js')]);
      const { Keypair, PublicKey } = await appState.getSolana();
      const name = document.querySelector('#token-name').value.trim() || 'Solana Coin';
      const symbol = document.querySelector('#token-symbol').value.trim().toUpperCase() || 'COIN';
      const input = normalizeLaunchInput({ name, symbol, supply: appState.LAUNCH_TOKEN_SUPPLY, decimals: 6 });
      const reserveConfig = await appState.getLaunchReserveConfig();
      // A paired coin buys its reserve and developer allocation with the paired
      // token; the SOL estimate then covers only network fees and accounts.
      const { readLaunchPair } = await import('../../features/launch/launch-pair-field.js');
      const pair = readLaunchPair();
      const developerBuy = await getInitialBuyQuote({ connection: appState.connection, input: { ...input, reserveTokens: appState.getCommunityAirdropTokens(), initialBuySol: developerBuySol, ...(pair || {}) } });
      const initialBuy = await appState.quoteAtomicReserveBuy({ connection: appState.connection, supply:input.supply, decimals:input.decimals,
        reserveTokens:appState.getCommunityAirdropTokens(), developerBaseUnits:pair ? 0n : developerBuy.amountBaseUnits, ...(pair ? { quoteMint: pair.quoteMint } : {}) });
      initialBuy.curvePremiumBps = appState.initialCurvePremiumBps(initialBuy.amountBaseUnits, initialBuy.global.initialVirtualTokenReserves.toString());
      const mint = Keypair.generate();
      const v3 = appState.feeRouterState.v3FeeRouter;
      if (!v3 || appState.feeRouterState.scope !== 'per-mint-v3') throw new Error('V3 launch configuration is not verified.');
      const{readLaunchAgencySelection}=await import('../../features/marketing/agency-selection.js');
      const launchV3={...v3,...(v3.agency?{agency:{...v3.agency,selectedAgents:readLaunchAgencySelection(appState.getLaunchBurnPolicy())}}:{})};
      const mintRouter = buildLaunchMintRouter({mint:mint.publicKey,payer,v3FeeRouter:launchV3,feeShares:appState.getFeeDistributionInputs()});
      const router = mintRouter.router.address;
      const BN = (await import('bn.js')).default;
      const quoteTokenProgram = pair ? (await appState.connection.getAccountInfo(new PublicKey(pair.quoteMint)))?.owner : null;
      if (pair && !quoteTokenProgram) throw new Error('The paired token was not found on Solana.');
      const estimateUri=privateStandard?devnetLaunchMetadataUri(mint.publicKey.toBase58(),'https://funded.vip'):devnetLaunchMetadataUri(mint.publicKey.toBase58());
      const launchInstructions = pair
        ? await PUMP_SDK.createV2AndBuyV2Instructions({ global:initialBuy.global, mint: mint.publicKey, name: input.name, symbol: input.symbol,
          uri: estimateUri, creator: router, user: payer, amount: new BN(initialBuy.amountBaseUnits.toString()),
          quoteAmount: new BN(initialBuy.maxSolAmountLamports.toString()), mayhemMode: false, quoteMint: new PublicKey(pair.quoteMint), quoteTokenProgram, holderReward: false })
        : initialBuy.amountBaseUnits > 0n
        ? await PUMP_SDK.createV2AndBuyInstructions({ global:initialBuy.global, mint: mint.publicKey, name: input.name, symbol: input.symbol, uri: estimateUri, creator: router, user: payer, amount: new (await import('bn.js')).default(initialBuy.amountBaseUnits.toString()), solAmount: new (await import('bn.js')).default(initialBuy.solAmountLamports.toString()), mayhemMode: false, cashback: false, holderReward: false })
        : [await PUMP_SDK.createV2Instruction({ mint: mint.publicKey, name: input.name, symbol: input.symbol, uri: estimateUri, creator: router, user: payer, mayhemMode: false, holderReward: false })];
      const launchBurn = appState.getLaunchBurnPolicy();
      const burnPlan = launchBurn.requiresBurn
        ? await prepareFundedLaunchBurn({ connection: appState.connection, payer, fundedMint: launchBurn.fundedMint, amountTokens: launchBurn.amountTokens })
        : null;
      const lookupTable = (await appState.connection.getAddressLookupTable(new PublicKey(reserveConfig.lookupTable), { commitment:'finalized' })).value;
      const reserve = await appState.launchReserveInstructions({ mint:mint.publicKey, payer, programId:reserveConfig.programId,
        authority:reserveConfig.authority, reserveTokens:appState.getCommunityAirdropTokens(), decimals:input.decimals });
      let plan;
      let estimates;
      for (let blockhashAttempt = 0; blockhashAttempt < 2; blockhashAttempt += 1) {
        // A finalized hash is visible across every backend in a load-balanced
        // Solana RPC pool. Retry once after the proxy cache window if a backend
        // still reports that it has not observed the hash.
        if (blockhashAttempt > 0) await new Promise(resolve => setTimeout(resolve, 1100));
        const latest = await appState.connection.getLatestBlockhash('finalized');
        plan = await appState.buildPumpLaunchPlan({ payer, mint, blockhash: latest.blockhash, launchInstructions,
          mintRouterInstruction: mintRouter?.instruction, reserveInstructions:[...reserve.instructions,...developerLockLaunchInstructions({mint:mint.publicKey,creator:payer,
            amount:pair?0n:developerBuy.amountBaseUnits,config:reserveConfig.developerTokenLock,quoteId:privateStandard&&developerBuy.amountBaseUnits>0n?'launch_service_0_0000000000000000':serviceQuote.id,lockSeconds:developerLockSeconds}),...(privateStandard?custodyStandardEstimateInstructions({payer,mint:mint.publicKey,estimate:serviceQuote,escrowReceiptMarker:developerBuy.amountBaseUnits>0n}):launchServiceFeeInstructions({payer,mint:mint.publicKey,quote:serviceQuote,escrowReceiptMarker:!pair&&developerBuy.amountBaseUnits>0n}))], lookupTable });
        if (burnPlan) plan.steps.unshift(promotionBurnStep({payer,mint,burnInstruction:burnPlan.instruction,
          quoteId:launchBurn.quoteId || 'launch_tier_0_0000000000000000',blockhash:latest.blockhash}));
        const estimateTransactions = plan.steps.map(step => step.transaction);
        try {
          // The split path still simulates every transaction; the legacy path is the original full launch simulation: connection.simulateTransaction(launchTransaction, undefined, [payer]).
          estimates = await Promise.all(estimateTransactions.map(async transaction => {
            const versioned = 'message' in transaction;
            const transactionFee = await appState.connection.getFeeForMessage(versioned ? transaction.message : transaction.compileMessage(), 'confirmed');
            if(transactionFee.value==null)throw new Error('Network fee quote is unavailable. Refresh before signing.');
            const transactionSimulation = versioned
              ? await appState.connection.simulateTransaction(transaction, { sigVerify:false, accounts:{ encoding:'base64', addresses:[payer.toBase58()] } })
              : await appState.connection.simulateTransaction(transaction, undefined, [payer]);
            if (transactionSimulation.value.err) {
              const reason = JSON.stringify(transactionSimulation.value.err);
              throw new Error(`The launch transaction could not be simulated on Solana: ${reason}.`);
            }
            const simulatedPayerBalance = transactionSimulation.value.accounts?.[0]?.lamports;
            const fee = Number(transactionFee.value);
            const estimatedSpend = balance - simulatedPayerBalance;
            if (!Number.isSafeInteger(simulatedPayerBalance) || !Number.isSafeInteger(fee) || !Number.isSafeInteger(estimatedSpend) || estimatedSpend < fee) throw new Error('The full Solana launch cost could not be verified.');
            return { fee, spend: estimatedSpend };
          }));
          break;
        } catch (error) {
          const blockhashMissing = /BlockhashNotFound|blockhash not found/i.test(String(error?.message || error));
          if (!blockhashMissing || blockhashAttempt > 0) throw error;
        }
      }
      if (!plan || !estimates) throw new Error('The Solana blockhash could not be refreshed for launch estimation.');
      const fee = estimates.reduce((total, item) => total + item.fee, 0);
      const estimatedSpend = estimates.reduce((total, item) => total + item.spend, 0);
      if (!Number.isSafeInteger(fee)
        || !Number.isSafeInteger(estimatedSpend) || estimatedSpend < fee) {
        throw new Error('The full Solana launch cost could not be verified.');
      }
      if (request !== appState.metricsRequest || !appState.isWalletSessionCurrent(session)) return;
      appState.launchBurnReadiness = burnPlan
        ? { ready: true, message: `Wallet verified to first burn ${appState.formatLaunchBurnAmount(launchBurn.amountTokens)} $RICH, then approve Pump creation${plan.mintRouterSeparate ? '; router initialization uses a separate approval' : ''}.` }
        : { ready: true, message: 'No creator-funded burn is required.' };
      appState.renderLaunchBurnSelection();
      const review=appState.launchReview({balance,serviceFeeLamports:serviceQuote.amountLamports,simulatedSpend:estimatedSpend,networkFee:fee,buyQuote:pair?0n:initialBuy.solAmountLamports,buyMaximum:pair?0n:initialBuy.maxSolAmountLamports,transactionCount:plan.steps.length,curvePremiumBps:initialBuy.curvePremiumBps,now:quoteStartedAt});
      if(!appState.freshLaunchReview(review))throw new Error('Estimate took too long and expired. Refresh before signing.');
      appState.launchCostReview=privateStandard&&developerBuy.amountBaseUnits>0n?
        {...review,developerBuySol,developerLockSeconds,developerBaseUnits:String(developerBuy.amountBaseUnits)}:review;
      appState.launchServiceQuote=serviceQuote;
      appState.launchEstimateRetry = null;
      appState.estimatedInitialBuyLamports=pair?0:Number(initialBuy.solAmountLamports);
      appState.estimatedInitialBuyTokens=Number(developerBuy.amountTokens);
      appState.updateLaunchPreview();
      appState.setWalletMetrics({ balance, fee: Number(appState.launchCostReview.budget) });
    } catch (error) {
      if (request === appState.metricsRequest && appState.isWalletSessionCurrent(session)) {
        const rawReason = String(error?.message || 'The exact Solana launch cost could not be verified.');
        const rateLimited = /\b429\b|rate limit|too many requests/i.test(rawReason);
        // Invalid form input is an expected validation state, not a runtime failure.
        const expectedInputError = [
          'Token name must be 1–32 characters.',
          'Ticker must contain 1–10 letters or numbers.',
          'Initial supply must be a positive whole number.',
          'Decimals must be an integer from 0 to 9.',
        ].includes(rawReason) || appState.developerBuyLimitReached(rawReason);
        if (!expectedInputError) console.warn('Launch cost estimate failed:', error);
        const reason = rateLimited
          ? 'Solana RPC is rate limited.'
          : rawReason.slice(0, 180);
        appState.launchEstimateRetry = { ...launchEstimateRetry(error, appState.launchEstimateRetry || {}), wallet: session.address, reason };
        const launchBurn = appState.getLaunchBurnPolicy();
        if (launchBurn.requiresBurn) {
          appState.launchBurnReadiness = { ready: false, message: error?.message || 'The $RICH burn could not be prepared.' };
          appState.renderLaunchBurnSelection();
        }
        appState.setWalletMetrics({ ...(balanceReadStarted ? { balance: fetchedBalance } : {}), fee: null, error: reason });
      }
    }
  }
  // app-source-end

  // app-source: 646
  function scheduleLaunchCostRefresh(){
    if (!appState.wallet || appState.launchSubmitting || appState.pendingLaunchReview) return;
    appState.metricsRequest += 1;
    clearTimeout(appState.launchCostRefreshTimer);
    appState.setWalletMetrics({ loading: true });
    appState.launchCostRefreshTimer = setTimeout(() => { appState.launchCostRefreshTimer = null; appState.refreshWalletInfo(); }, 350);
  }
  // app-source-end

  return { refreshWalletInfo, scheduleLaunchCostRefresh };
}
