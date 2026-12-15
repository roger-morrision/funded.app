import{createQaSourceV3Boundary}from'../devnet-qa-source-v3-boundary.mjs';
import { createV3CreatorSettlementRoutes } from './v3-creator-settlement.mjs';
import { createV3RewardFundingRoutes } from './v3-reward-funding.mjs';
import { createV3XClaimRoutes } from './v3-x-claims.mjs';
import { createV3RecipientBatchRoutes } from './v3-recipient-batch-claims.mjs';
import { createV3CategoryBatchRoutes } from './v3-category-batch-disbursement.mjs';
import { createV3BuybackRoutes } from './v3-buyback.mjs';
import {createTradeFinancialWakeRoutes} from './trade-financial-wakeup.mjs';
import {createPairedTokenClaimRoutes} from './paired-token-claims.mjs';

const retiredFinancialPath = path => path === '/api/settlements/claims'
  || path === '/api/payout-obligations/sol'
  || path === '/api/x-fee/obligations'
  || path === '/api/referral-claims/prepare'
  || path === '/api/keeper/reconcile-wrapped-sol'
  || /^\/api\/sol-claims\/[^/]+\/(?:prepare|verify|attest|execute)$/.test(path)
  || /^\/api\/referral-claims\/[^/]+\/(?:verify|execute)$/.test(path)
  || /^\/api\/tokens\/[^/]+\/creator-claim\/(?:prepare|request|settle)$/.test(path)
  || /^\/api\/tokens\/[^/]+\/reward-funding\/(?:pending|settle)$/.test(path);

// Keep V3 settlement before category funding at the same dispatch position.
export function createV3Routes(dependencies) {
  const qaSourceBoundary=createQaSourceV3Boundary(dependencies);dependencies=qaSourceBoundary.dependencies;
  const settlement = createV3CreatorSettlementRoutes(dependencies);
  const rewardFunding = createV3RewardFundingRoutes(dependencies);
  // On-demand creator reward funding for an X claim: the same operator-signed
  // path as the automatic keeper disbursement, invoked only after the claim's
  // X and wallet sessions are verified.
  const fundingRoute = createV3RewardFundingRoutes({ ...dependencies, requireAuthorized:() => true,
    body:async req => req.internalInput, referralSession:async () => null,
    env:{ ...(dependencies.env || process.env), FUNDED_V3_AUTO_DISBURSEMENT_ENABLED:'true' },
    respond:(res, status, data) => { res.result = { status, data }; } });
  // The X owner's receiving wallet pays the funding transaction's network fee.
  const fundCreatorReward = async ({ mint, collectionSignature, feePayer, expiresAt, walletApprovalId, walletSignedTransaction,readOuterUserFees }) => {
    const out = {};
    await fundingRoute({ method:'POST', headers:{},internalXOuterFeeReader:readOuterUserFees, internalInput:{ mint, collectionSignature, action:'creator-reward-funding',
      claimFeePayer:feePayer,claimFeePayerExpiresAt:expiresAt, walletApprovalId, walletSignedTransaction } },
      out, new URL('http://internal/api/keeper/disburse-v3'));
    return out.result || { status:500, data:{} };
  };
  // One reward-vault transfer for several X rewards of a token, run after the claim's sessions are verified.
  const xFunding = createV3RecipientBatchRoutes({ ...dependencies, internalX:true,
    referralSession:async req => req.internalSession,
    respond:(res, status, data) => { res.result = { status, data }; } });
  const fundXRewardsBatch = async ({ mint, xUserId, wallet, expiresAt, sources, walletApprovalId, walletSignedTransaction,readOuterUserFees }) => {
    const out = {};
    await xFunding({ method:'POST', headers:{},internalXOuterFeeReader:readOuterUserFees, internalSession:{ wallet, expiresAt }, internalInput:{ xUserId, sources, walletApprovalId, walletSignedTransaction } },
      out, new URL(`http://internal/api/tokens/${encodeURIComponent(mint)}/v3-x-funding-batch`));
    return out.result || { status:500, data:{} };
  };
  const xClaims = createV3XClaimRoutes({ ...dependencies, fundCreatorReward, fundXRewardsBatch });
  const recipientBatch = createV3RecipientBatchRoutes(dependencies);
  const categoryBatch = createV3CategoryBatchRoutes(dependencies);
  const buyback = createV3BuybackRoutes(dependencies);
  const tradeWake=createTradeFinancialWakeRoutes(dependencies);
  const pairedClaims=createPairedTokenClaimRoutes(dependencies);
  return qaSourceBoundary.wrap(async (req, res, url) => {
    if (['GET', 'POST'].includes(req.method) && retiredFinancialPath(url.pathname)) {
      dependencies.respond(res, 410, { error:'This legacy fee route is retired. This action requires a verified V3 launch and payout path.' });
      return true;
    }
    return await tradeWake(req,res,url) || await settlement(req, res, url) || await recipientBatch(req, res, url) || await categoryBatch(req, res, url) || await rewardFunding(req, res, url)
      || await xClaims(req, res, url) || await buyback(req, res, url) || await pairedClaims(req, res, url);
  });
}
