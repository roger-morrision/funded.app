import {createHash} from 'node:crypto';
import {buildRewardManifest} from '../reward-merkle.js';
import {plannedRewardPayoutAt} from '../protocol-guard.js';
import {SOLANA_GENESIS} from '../solana-network.js';
import {allocationAuditHash} from './allocation-audit-hash.mjs';
import {createGenerationRewardBoundary,generationScopedRewardStore,capturedGenerationRewardStore,requireGenerationRewardFundingEvidence} from './devnet-generation-reward-boundary.mjs';

// Keep direct entitlement creation in its original store transaction, with
// live call-time inputs and the original validation function identity.
export function createDirectRewardRecorder({store,cluster,requireUnits,generation,applicationStore,generationRewardStore}) {
  const base=capturedGenerationRewardStore(store),boundary=createGenerationRewardBoundary({generation,applicationStore,rewardStore:generationRewardStore||base});
  async function recordDirectFunded(input) {
    const scope=await boundary.acquire(input,'fund',{generationPermit:input.generationPermit});
    if(boundary.selected())requireGenerationRewardFundingEvidence(input.generationFundingEvidence);
    const executionStore=generationScopedRewardStore(store,boundary,scope);
    const amount = requireUnits(String(input.amount), 'Direct reward amount');
    if (!input.id || !input.mint || !input.recipient || !input.fundingSignature || input.balanceDeltaVerified !== true || !['creator', 'x', 'community', 'operations'].includes(input.kind)) throw new Error('A direct reward requires a kind, recipient, immutable ID, finalized funding signature, and verified balance delta.');
    const fundedAt = Number(input.fundedAt || Math.floor(Date.now() / 1000));
    const id = `direct:${input.kind}:${input.id}`, cycleId = createHash('sha256').update(`funded-direct-cycle-v1:${id}`).digest('hex');
    const manifest = buildRewardManifest({ cycleId, asset:String(input.asset || 'SOL'), allocations:[{ recipient:String(input.recipient), amount }] });
    const row = { id, mint:String(input.mint), asset:String(input.asset || 'SOL'), kind:input.kind, periodStart:fundedAt - 1, cutoffAt:fundedAt, payoutAt:plannedRewardPayoutAt(cluster, fundedAt), status:'prepared', sourceId:String(input.id), fundingSignature:String(input.fundingSignature), balanceDeltaVerified:true, manifest, payments:{}, ...(input.batch ? { batch:input.batch } : {}), createdAt:new Date().toISOString() };
    if(input.kind==='x'&&input.feePayerMode!==undefined){
      if(cluster!=='devnet'||input.feePayerMode!=='recipient-wallet-v1'||input.xClaim?.wallet!==String(input.recipient)
        ||!/^\d{1,24}$/.test(String(input.xClaim.userId))||!/^[a-f0-9]{64}$/.test(String(input.xClaim.sourceHash)))throw Error('Explicit X receiving-wallet fee identity is invalid.');
      Object.assign(row,{cluster,genesisHash:SOLANA_GENESIS[cluster],feePayerMode:input.feePayerMode,xClaim:structuredClone(input.xClaim)});
    }
    return executionStore.transaction(state => {
      state.schedules ||= {};
      const prior = state.schedules[id];
      if (prior) {
        if (prior.manifest?.root !== row.manifest.root || prior.mint !== row.mint
          || prior.kind !== row.kind || prior.asset !== row.asset
          || JSON.stringify(prior.batch || null) !== JSON.stringify(row.batch || null)
          || prior.sourceId !== row.sourceId || prior.fundingSignature !== row.fundingSignature
          || prior.balanceDeltaVerified !== true)
          throw new Error('Direct reward ID already exists with different immutable data.');
        if(prior.feePayerMode!==undefined&&row.feePayerMode!==undefined&&(prior.feePayerMode!==row.feePayerMode||allocationAuditHash(prior.xClaim)!==allocationAuditHash(row.xClaim)))
          throw Error('X receiving-wallet fee identity differs from the immutable schedule.');
        return structuredClone(prior);
      }
      state.schedules[id] = row;
      return structuredClone(row);
    });
  }

  return recordDirectFunded;
}
