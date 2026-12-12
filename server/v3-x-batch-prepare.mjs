import { createHash } from 'node:crypto';
import { isDeepStrictEqual } from 'node:util';
import { rewardAddresses } from './automatic-reward-chain.mjs';
import { reconcileV3Allocations } from './v3-allocation-reconciliation.mjs';
import { expectedCreatorRewardAmount, creatorRewardHolderLamports } from './v3-reward-funding-records.mjs';
import { loadRowFunding, validBatchRow } from './v3-batch-funding.mjs';
import { financialRecordNetwork } from './financial-network.mjs';
import { SOLANA_GENESIS } from '../solana-network.js';
import { allowsXFundingPayer } from './x-wallet-claim-source.mjs';

const SIGNATURE = /^[1-9A-HJ-NP-Za-km-z]{64,88}$/;
const fail = (status, error) => ({ error:{ status, data:{ error } } });

// Verifies every unpaid X reward of a token against finalized chain evidence once
// (one cumulative allocation pass and one proof per funding transfer, not one
// per collection), then binds all of them to the claiming wallet in one update.
export async function prepareXBatch({ store, mint, userId, wallet, sources, batchId, programId, approvedHash, authority,
  connection, solanaCluster, loadSettlement, loadFunding, verifyPolicy, sessionsCurrent }) {
  try { await reconcileV3Allocations({ store, connection, mint, loadSettlement, cluster:solanaCluster }); }
  catch (error) { return fail(409, String(error.message || error)); }
  const state = await store.read();
  const launch = state.launches?.[mint];
  if (!launch?.onchainVerified || !financialRecordNetwork(launch, solanaCluster) || launch.pumpFeeRoute?.programId !== programId
    || !/^[a-f0-9]{64}$/i.test(approvedHash)) return fail(409, 'A verified V3 launch is required.');
  const policy = await verifyPolicy({ connection, programId, mint, creator:launch.creatorWallet,
    initialAuthority:launch.pumpFeeRoute.initialAuthority, split:launch.pumpFeeRoute.protocolSplit });
  if (!policy.verified) return fail(409, 'The immutable V3 creator fee policy is not verified.');
  const vaultKey = rewardAddresses({ programId, authority:authority.publicKey, mint }).vault, vault = vaultKey.toBase58();
  const proofs = new Map(), plans = {};
  for (const key of sources) {
    const collection = state.collections?.[key], settled = state.v3Settlements?.[key], funding = state.v3CreatorRewardFunding?.[key];
    const direct = settled?.allocationPlan?.creatorDirected;
    if (collection?.mint !== mint || collection.signature !== key || !financialRecordNetwork(collection, solanaCluster)
      || collection.scope !== 'per-mint-v3' || collection.status !== 'collected' || collection.onchainVerified !== true
      || collection.attribution !== 'mint-verified' || collection.programId !== programId
      || !financialRecordNetwork(settled, solanaCluster, { legacyDevnet:true }) || settled?.status !== 'finalized'
      || settled.mint !== mint || settled.collectionSignature !== key || settled.allocationPlan?.status !== 'allocated-not-funded'
      || String(direct?.xUserId) !== userId || !/^[1-9]\d*$/.test(String(direct?.xLamports || '')))
      return fail(409, 'A matching finalized V3 X allocation is required for every combined reward.');
    const amount = expectedCreatorRewardAmount(funding, direct);
    if (!financialRecordNetwork(funding, solanaCluster, { legacyDevnet:true }) || funding?.status !== 'finalized'
      || funding.mint !== mint || !SIGNATURE.test(String(funding.signature || ''))
      || funding.amount !== String(amount) || funding.recipient !== vault)
      return fail(409, 'A matching finalized V3 reward funding record is required for every combined reward.');
    const shared = proofs.get(funding.signature);
    if (shared) {
      if (!funding.batch || !isDeepStrictEqual(shared.batch, funding.batch) || !validBatchRow(funding, key))
        return fail(409, 'The recorded V3 reward funding does not match its combined transfer.');
      if (!allowsXFundingPayer(funding, {wallet, authority:launch.pumpFeeRoute.initialAuthority, proof:shared.proof}))
        return fail(409, 'The retained X funding original is unavailable.');
    } else {
      const proof = await loadRowFunding(loadFunding, funding, { connection, cluster:solanaCluster, signature:funding.signature,
        programId, mint, authority:authority.publicKey, creator:launch.creatorWallet,
        initialAuthority:launch.pumpFeeRoute.initialAuthority,
        withdrawalId:createHash('sha256').update(`funded.v3.creator-reward-funding.v1:${settled.settlementSignature}`).digest(),
        category:0, amount, recipient:vaultKey,
        split:launch.pumpFeeRoute.protocolSplit, protectedPolicy:policy.protectedPolicy, beneficiary:1,
        holderAmount:creatorRewardHolderLamports(funding, direct) }, key);
      if (!financialRecordNetwork(proof, solanaCluster, { legacyDevnet:true }) || !proof?.balanceDeltaVerified
        || proof.signature !== funding.signature || proof.amount !== String(amount))
        return fail(409, 'Finalized V3 reward-vault funding proof is unavailable.');
      if (!allowsXFundingPayer(funding, {wallet, authority:launch.pumpFeeRoute.initialAuthority, proof}))
        return fail(409, 'The retained X funding original is unavailable.');
      proofs.set(funding.signature, { batch:funding.batch, proof });
    }
    plans[key] = { xLamports:direct.xLamports, fundingSignature:funding.signature };
  }
  if (!await sessionsCurrent()) return fail(401, 'Your sign-in changed or expired. Sign in again to claim.');
  const bound = await store.update(current => {
    if (!isDeepStrictEqual(current.launches?.[mint], launch)) return false;
    for (const key of sources) {
      const prior = current.v3XClaims?.[key];
      if (!isDeepStrictEqual(current.v3Settlements?.[key], state.v3Settlements[key])
        || !isDeepStrictEqual(current.v3CreatorRewardFunding?.[key], state.v3CreatorRewardFunding[key])) return false;
      if (prior && (prior.mint !== mint || prior.xUserId !== userId || prior.status === 'paid'
        || prior.amountLamports !== plans[key].xLamports || prior.fundingSignature !== plans[key].fundingSignature
        || prior.wallet && prior.wallet !== wallet || prior.batchId && prior.batchId !== batchId)) return false;
    }
    current.v3XClaims ||= {};
    for (const key of sources) {
      const row = current.v3XClaims[key] || { cluster:solanaCluster, genesisHash:SOLANA_GENESIS[solanaCluster],
        collectionSignature:key, sourceCollectionSignature:key, mint, xUserId:userId, amountLamports:plans[key].xLamports,
        fundingSignature:plans[key].fundingSignature, createdAt:new Date().toISOString() };
      row.wallet = wallet; row.batchId = batchId;
      row.status = ['paid', 'verification-pending'].includes(row.status) ? row.status : 'ready';
      row.verifiedAt ||= new Date().toISOString();
      current.v3XClaims[key] = row;
    }
    return true;
  });
  return bound ? { ok:true } : fail(409, 'The X rewards changed before the combined claim. Refresh and retry.');
}
