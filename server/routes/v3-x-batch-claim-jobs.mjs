import { PublicKey } from '@solana/web3.js';
import {admitGenerationHttpSources}from'../devnet-generation-http.mjs';
import { createWalletClaimJobs } from '../v3-wallet-claim-jobs.mjs';

const batchPath = /^\/api\/tokens\/([^/]+)\/v3-x-claim-batch\/(execute|status)$/;
const approvalPattern = /^[a-f0-9]{64}$/;
const statusFields = new Set(['expectedReceivingWallet', 'walletApprovalId']);
const approvalId = input => typeof input.walletApprovalId === 'string' && approvalPattern.test(input.walletApprovalId)
  ? input.walletApprovalId : null;
export const matchXBatchClaimPath = path => path.match(batchPath);

export function createXBatchClaimJobs({ respond, store, rewardStore, generation, waitMs, deadlineMs, solanaCluster, originAllowed, env,
  xSession, referralSession, sessionsCurrent, claimBody, receivingWalletCurrent, executeBatch, sendApprovalEarly }) {
  const { json, runClaimJob, observeClaimJob, awaitWalletInput, claimDeadline } = createWalletClaimJobs({
    respond, waitMs, maxCompleted: 64,
  });
  async function handleBatchJob(req, res, url) {
    const match = req.method === 'POST' && matchXBatchClaimPath(url.pathname);
    if (!match) return false;
    const observe = match[2] === 'status';
    if (solanaCluster !== 'devnet' || !originAllowed(req, env.CORS_ORIGIN))
      return json(res, 403, { error:'V3 X claims require the Devnet app origin.' });
    if (env.FUNDED_V3_X_CLAIMS_ENABLED !== 'true')
      return json(res, 503, { error:'V3 X claims are not activated.' });
    let mint;
    try { mint = new PublicKey(decodeURIComponent(match[1])).toBase58(); }
    catch { return json(res, 400, { error:'A valid V3 mint is required.' }); }
    const userId = String((await xSession(req))?.user?.id || '');
    if (!/^\d{1,24}$/.test(userId)) return json(res, 401, { error:'Sign in with the selected X account.' });
    const { wallet, expiresAt } = await referralSession(req) || {};
    if (!wallet || !Number.isFinite(expiresAt) || expiresAt <= Date.now())
      return json(res, 401, { error:'Sign in with your receiving wallet to claim this reward.' });

    const input = await claimBody(req);
    if (observe && (typeof input !== 'object' || Array.isArray(input) || !Object.hasOwn(input, 'expectedReceivingWallet')
      || Object.keys(input).some(field => !statusFields.has(field))
      || Object.hasOwn(input, 'walletApprovalId') && !approvalId(input)))
      return json(res, 400, { error:'Provide the receiving wallet and optional exact approval ID.' });
    if (!await receivingWalletCurrent(req, res, wallet)) return true;
    if(!observe&&!await admitGenerationHttpSources({generation,store,rewardStore,mints:[mint],req,url,input,context:{wallet,userId},respond,res}))return true;
    const key = JSON.stringify([mint, userId, wallet, String(env.FUNDED_V3_FEE_ROUTER_PROGRAM_ID || ''),
      String(env.FUNDED_V3_PROGRAM_DATA_SHA256 || ''), approvalId(input)]);
    const authorizeDelivery = async () => {
      if (await sessionsCurrent(req, { userId, wallet, deadline:expiresAt })) return true;
      json(res, 401, { error:'Your sign-in changed or expired. Sign in again to check this claim.' });
      return false;
    };
    // An exact co-signed approval is broadcast before the claim's slow re-checks.
    if (!observe && input?.walletSignedTransaction) await sendApprovalEarly?.(req, { mint, wallet, input });
    if (!observe) return runClaimJob({ key, input, deadlineAt: Math.min(Date.now()+deadlineMs, expiresAt), res,
      authorizeDelivery, start: target => executeBatch(req, target, match) });

    const result = await observeClaimJob({ key, trackDelivery:true });
    if (!await authorizeDelivery()) return true;
    if (result && result.data?.code !== 'WALLET_APPROVAL_EXPIRED') {
      result.acknowledgeDelivery();
      return json(res, result.status, result.data);
    }
    return json(res, 409, { status:'verification-pending', code:'X_WALLET_CLAIM_PENDING', mint, wallet,
      originalOnly:true, retryable:false, error:'Check this same X claim and its original receipts before approving anything else.' });
  }
  return { json, awaitWalletInput, claimDeadline, handleBatchJob };
}
