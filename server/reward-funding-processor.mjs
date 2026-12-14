import {createGenerationRewardBoundary,createGenerationRewardStoreCoordinator,capturedGenerationRewardStore,requireGenerationRewardFundingEvidence} from './devnet-generation-reward-boundary.mjs';
export function createRewardFundingProcessor({ store, chain, scheduler,generation,applicationStore }) {
  const base=capturedGenerationRewardStore(store),boundary=createGenerationRewardBoundary({generation,applicationStore,rewardStore:base}),coordinator=createGenerationRewardStoreCoordinator({store,boundary});store=coordinator.store;
  const retryable = row => row.status === 'pending'
    || (row.asset === 'SOL' && row.status === 'funding' && Boolean(row.fundingSignature));
  async function processPending() {
    const readiness = await chain.readiness();
    if (!readiness.constrainedPayouts) return { status:'unavailable', reasons:readiness.reasons || [], pending:0, funded:0 };
    const requests = await store.transaction(state => structuredClone(Object.values(state.fundingRequests || {}).filter(retryable)));
    let funded = 0;
    for (const request of requests) {
      const generationPermit=await boundary.acquire(request,'fund',{generationPermit:request.generationPermit});
      if(boundary.selected())requireGenerationRewardFundingEvidence(request.generationFundingEvidence);
      const locked = await store.transaction(state => {
        const current = state.fundingRequests?.[request.id];
        if (!current || !retryable(current)) return false;
        current.status = 'funding'; current.startedAt = new Date().toISOString(); return true;
      });
      if (!locked) continue;
      try {
        if (request.kind === 'community-reserve') {
          if (request.asset !== 'SOL' || request.recipient) throw new Error('Community reserve requests must hold SOL without a payout recipient.');
          const funding = await chain.fundCommunitySolVaultFromMintRouter({ mint:request.mint, amount:request.amount,
            fundingId:request.id, creator:request.approvedCreator, fundingSignature:request.fundingSignature,generationPermit });
          if (funding.balanceDeltaVerified !== true || !funding.claim || !funding.vault) throw new Error('Community reserve requires a verified vault funding claim.');
          await store.transaction(state => { state.fundingRequests[request.id] = { ...state.fundingRequests[request.id],
            status:'funded', fundingSignature:funding.signature || null, fundingClaim:funding.claim,
            vault:funding.vault, balanceDeltaVerified:true, fundedAt:new Date().toISOString() }; });
          funded += 1;
          continue;
        }
        const funding = request.asset === 'SOL'
          ? await chain.fundSolVaultFromMintRouter({ mint:request.mint, amount:request.amount,
            fundingId:request.id, kind:request.kind, creator:request.approvedCreator,
            fundingSignature:request.fundingSignature,generationPermit })
          : await chain.fundTokenVault({ mint:request.mint, asset:request.asset, amount:request.amount, decimals:request.decimals,generationPermit });
        const received = BigInt(funding.amount);
        const requested = BigInt(request.amount);
        if (funding.balanceDeltaVerified !== true || received <= 0n || received > requested
          || (request.asset === 'SOL' && received !== requested)) throw new Error('Vault funding lacks a valid verified amount.');
        const evidence = { fundingSignature:funding.signature || `existing:${funding.claim || funding.tokenAccount}`, balanceDeltaVerified:funding.balanceDeltaVerified, fundedAt:Math.floor(Date.now()/1000) };
        const fundedAmount = received.toString();
        const scheduled = request.kind === 'holder'
          ? await scheduler.recordFundedPool({ id:request.id, mint:request.mint, asset:request.asset, amount:fundedAmount, ...evidence,generationPermit,generationFundingEvidence:request.generationFundingEvidence })
          : await scheduler.recordDirectFunded({ id:request.id, mint:request.mint, asset:request.asset, kind:request.kind, recipient:request.recipient, amount:fundedAmount, ...evidence,generationPermit,generationFundingEvidence:request.generationFundingEvidence });
        await store.transaction(state => { state.fundingRequests[request.id] = { ...state.fundingRequests[request.id], status:'funded', fundingSignature:funding.signature || null, fundingClaim:funding.claim || null, scheduleId:scheduled.id,
          fundedAmount, grossAmount:funding.grossAmount || request.amount, balanceDeltaVerified:true, fundedAt:new Date().toISOString() }; });
        funded += 1;
      } catch (error) {
        const reason = String(error.message || error);
        await store.transaction(state => { state.fundingRequests[request.id] = { ...state.fundingRequests[request.id],
          status:error.code === 'CREATOR_SIGNATURE_REQUIRED' ? 'awaiting-creator-signature' : 'verification-pending',
          reason, lastAttemptAt:new Date().toISOString() }; });
      }
    }
    return { status:'processed', pending:requests.length, funded };
  }
  return { processPending:()=>coordinator.run(async()=>{const requests=Object.values((await base.read()).fundingRequests||{}).filter(retryable);
    return{id:'pending-reward-funding',mint:requests[0]?.mint,sources:requests};},'fund',processPending) };
}
