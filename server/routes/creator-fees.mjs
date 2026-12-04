import {holderShareFundedByCombinedRecord} from '../v3-reward-funding-records.mjs';
import { homeLaunchFeeIndex } from '../home-launch-fee-index.mjs';
import { PublicKey } from '@solana/web3.js';
import {SharedRpcConnection as Connection} from '../rpc-connection.mjs';
import { creatorVaultPda } from '@pump-fun/pump-sdk';
import {readPumpCreatorFeeBalance} from '../pump-fee-balance.mjs';
import { solFromLamports } from '../../fee-activity-amount.js';
import {assertRpcNetwork,requireSolanaCluster} from '../../solana-network.js';
import {financialRecordNetwork} from '../financial-network.mjs';
import {v3FeeReceivers} from '../v3-fee-receivers.mjs';

export function createCreatorFeesRoutes({ store, solanaCluster, route, solanaRpcUrl, databaseUrl, respond,
  env=process.env,connectionFactory=url=>new Connection(url,'confirmed'),readBalance=readPumpCreatorFeeBalance }) {
  requireSolanaCluster(solanaCluster);
  const json = (...args) => { respond(...args); return true; };
  return async function handleCreatorFeesRoutes(req, res, url) {
    if (req.method === 'GET' && url.pathname === '/api/home/launch-filter-fees')
      return json(res, 200, homeLaunchFeeIndex(await store.readHomeFeeInputs(), solanaCluster));
    const tokenActivityMint = req.method === 'GET'
      ? route(url.pathname, req.method, /^\/api\/tokens\/([^/]+)\/fee-activity$/) : null;
    if (!tokenActivityMint) return false;
    let mint;
    try { mint = new PublicKey(decodeURIComponent(tokenActivityMint)).toBase58(); }
    catch { return json(res, 400, { error:'A valid Solana mint is required.' }); }
    const balanceOnly = url.searchParams?.get('view') === 'balance';
    const state = balanceOnly ? null : await store.read();
    const launch = balanceOnly ? await store.readLaunch(mint) : state.launches?.[mint];
    if (!launch) return json(res, 404, { error:'Launch not found.' });
    if (!launch.onchainVerified || !financialRecordNetwork(launch,solanaCluster)
      || launch.pumpFeeRoute?.scope !== 'per-mint-v3' || launch.pumpFeeRoute.router !== launch.creator
      || launch.pumpFeeRoute.programId !== env.FUNDED_V3_FEE_ROUTER_PROGRAM_ID)
      return json(res, 410, { error:'Only verified V3 launch fee activity is available.' });
    let pumpVault = null, pumpAccruedLamports = null, pumpError = null;
    let timeout;
    try {
      const owner = new PublicKey(launch.creator);
      const connection=connectionFactory(solanaRpcUrl);
      if (solanaCluster==='mainnet-beta') await assertRpcNetwork(connection,solanaCluster);
      pumpVault = creatorVaultPda(owner).toBase58();
      const amount = await Promise.race([
        readBalance({connection,creator:owner}),
        new Promise((_, reject) => { timeout = setTimeout(() => reject(new Error('Pump vault read timed out')), 15000); }),
      ]);
      pumpAccruedLamports = amount.toString();
    } catch { pumpError = 'Pump vault balance verification is temporarily unavailable.'; }
    finally { clearTimeout(timeout); }
    const pump = { vault:pumpVault, accruedLamports:pumpAccruedLamports,
      status:pumpError || pumpAccruedLamports == null ? 'unavailable' : 'confirmed', error:pumpError };
    if (balanceOnly) return json(res, pumpError ? 503 : 200, { mint, cluster:solanaCluster,
      overview:{ available:!pumpError, scope:'per-mint-v3', pump } });
    const collections = Object.values(state.collections || {}).filter(row => row.mint === mint
      && financialRecordNetwork(row,solanaCluster)
      && row.scope === 'per-mint-v3' && row.status === 'collected' && row.onchainVerified === true
      && row.programId === launch.pumpFeeRoute.programId && row.router === launch.pumpFeeRoute.router)
      .map(row => {
        const related=bucket=>{
          const entry=state[bucket]?.[row.signature];
          return financialRecordNetwork(entry,solanaCluster,{legacyDevnet:true})
            && entry.mint===mint && entry.programId===launch.pumpFeeRoute.programId
            && entry.collectionSignature===row.signature ? entry : null;
        };
        const settled = related('v3Settlements');
        const holderRecord = related('v3HolderRewardFunding')
          || (holderShareFundedByCombinedRecord(state, row.signature, settled?.allocationPlan?.creatorDirected) ? related('v3CreatorRewardFunding') : null);
        const payout = related('v3CreatorWalletPayout');
        const allocation = settled?.allocationPlan?.creatorDirected?.walletLamports;
        const payoutVerified = payout?.status === 'finalized' && payout.balanceDeltaVerified === true
          && payout.collectionSignature === row.signature && payout.mint === mint
          && payout.programId === launch.pumpFeeRoute.programId && payout.category === 0
          && payout.recipient === launch.creatorWallet && payout.amount === allocation
          && /^[1-9]\d*$/.test(String(allocation || '')) && Boolean(payout.signature);
        return { signature:row.signature, recordedAt:row.recordedAt || null,
        amountLamports:solFromLamports(row.collectedLamports) == null ? null : String(row.collectedLamports),
        settlement:settled?.status || 'pending',
        allocationPlan:settled?.status === 'finalized' ? settled.allocationPlan : null,
        communityFunding:related('v3CommunityFunding')?.status || 'pending',
        creatorRewardFunding:related('v3CreatorRewardFunding')?.status || 'pending',
        holderRewardFunding:holderRecord?.status || 'pending',
        holderRewardFundingVerified:holderRecord?.status === 'finalized' && holderRecord.balanceDeltaVerified === true,
        communityFundingVerified:related('v3CommunityFunding')?.status === 'finalized'
          && related('v3CommunityFunding').balanceDeltaVerified === true,
        creatorRewardFundingVerified:related('v3CreatorRewardFunding')?.status === 'finalized'
          && related('v3CreatorRewardFunding').balanceDeltaVerified === true,
        creatorWalletPayout:payout?.status || 'pending', creatorWalletPayoutVerified:payoutVerified,
        operationsPayout:related('v3OperationsPayout')?.status || 'pending',
        referralPayouts:[1,2,3].map(level=>{
          const entry=state.v3ReferralPayouts?.[`${row.signature}:${level}`];
          return financialRecordNetwork(entry,solanaCluster,{legacyDevnet:true})&&entry.mint===mint
            &&entry.programId===launch.pumpFeeRoute.programId&&entry.collectionSignature===row.signature
            ? entry.status : 'pending';
        }),
        referralPayable:[1,2,3].map(level=>Boolean(settled?.referralUpline?.[level-1])),
        buyback:related('v3BuybackOrders')?.status || 'pending' };
      });
    const activity = { collections:collections.map(row => ({ signature:row.signature,
      recordedAt:row.recordedAt, collectedLamports:row.amountLamports })),
      claims:collections.filter(row => row.settlement === 'finalized').map(row => ({
        claimSignature:row.signature, status:'finalized',
        grossLamports:solFromLamports(row.amountLamports) == null ? null : row.amountLamports,
        grossCreatorFees:solFromLamports(row.amountLamports), grossCreatorFeesUnit:'SOL',
        asset:'SOL', claimedAt:null })) };
    return json(res, 200, { mint, cluster:solanaCluster,
      source:databaseUrl ? 'funded.app-postgresql' : 'funded.app-file-ledger',
      coverage:'verified-v3-collections', ...activity,
      overview:{ available:true, scope:'per-mint-v3', creatorWallet:launch.creatorWallet,
        receivers:v3FeeReceivers({ collections:Object.values(state.collections || {}).filter(row => row.mint === mint && row.status === 'collected'), state, launch }),
        automaticSettlementEnabled:process.env.FUNDED_V3_AUTO_SETTLEMENT_ENABLED === 'true',
        automaticDisbursementEnabled:process.env.FUNDED_V3_AUTO_DISBURSEMENT_ENABLED === 'true',
        pump,
        collections, gates:{ settlement:process.env.FUNDED_V3_SETTLEMENT_ENABLED === 'true',
          communityFunding:process.env.FUNDED_V3_COMMUNITY_FUNDING_ENABLED === 'true',
          creatorRewardFunding:process.env.FUNDED_V3_CREATOR_REWARD_FUNDING_ENABLED === 'true',
          holderRewardFunding:process.env.FUNDED_V3_CREATOR_REWARD_FUNDING_ENABLED === 'true',
          creatorWalletPayout:process.env.FUNDED_V3_CREATOR_WALLET_PAYOUT_ENABLED === 'true',
          referralPayout:process.env.FUNDED_V3_REFERRAL_PAYOUT_ENABLED === 'true',
          operationsPayout:process.env.FUNDED_V3_OPERATIONS_PAYOUT_ENABLED === 'true',
          buyback:process.env.FUNDED_V3_BUYBACK_ENABLED === 'true' } },
      sharedRouter:null });
  };
}
