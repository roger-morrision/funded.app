// Read-only intake for the selected Standard source. A candidate is never a
// grant. Every POST independently rechecks the current registry and native bank.
import assert from 'node:assert/strict';
import {requireDevnetGenerationAdmission} from './devnet-generation-admission.mjs';
import {requireOwnedCustodyHistoryReader} from './postgres-store.mjs';
import {recordedPumpCollectionPins,pumpCollectionIntentHash} from './custody-native-pump-collection-adapter.mjs';
import {automaticV3Actions} from './automatic-v3-actions.mjs';
import {pausedFeeCollectionMints} from './fee-collection-pause.mjs';

// Assignment and schedule fields can change independently of the fixed proof.
export function holderProjectionMatches(pool,row){
  return Boolean(pool&&pool.id==='v3:'+row.collectionSignature&&pool.mint===row.mint&&pool.asset==='SOL'
    &&pool.kind==='holder'&&pool.fundedAt===row.blockTime&&pool.fundingSignature===row.signature
    &&pool.amount===row.amount&&pool.eventId===row.custodyEventId&&pool.balanceDeltaVerified===true
    &&pool.custodyReservationId===row.custodyReservationId);
}

export async function custodyKeeperCandidates({store,generation}){
  const owned=requireDevnetGenerationAdmission(generation),g=owned.policy.generation,env=owned.context.env;
  generation.assertStoreBindings({store,rewardStore:owned.rewardStore});
  const history=requireOwnedCustodyHistoryReader(store);
  await generation.assertReleaseCurrent();
  const state=await store.read(),paused=pausedFeeCollectionMints(env);
  const supported=Object.values(state.launches||{}).filter(row=>row?.onchainVerified===true&&!row.archivedAt
    &&row.cluster==='devnet'&&row.marketingAgency&&row.pumpFeeRoute?.scope==='per-mint-v3');
  const selected=await generation.filterLaunchRows(supported,{kind:'protected-v3-launch'});
  const current=new Map(selected.map(({mint})=>[mint,pumpCollectionIntentHash(recordedPumpCollectionPins(state,g,mint))]));
  const all=[...current.values()],found=new Map();
  for(let start=0;start<all.length;start+=128){
    const rows=await history.collectionOriginals({genesisHash:g.genesisHash,authority:g.deployment.authority,
      generationId:g.generationId,intentHashes:all.slice(start,start+128)});
    for(const [hash,id] of rows)found.set(hash,id);
  }
  const automaticSettlementEnabled=env.FUNDED_V3_AUTO_SETTLEMENT_ENABLED==='true'&&env.FUNDED_V3_SETTLEMENT_ENABLED==='true';
  const pendingV3Collections=[],pendingV3Settlements=[],mints=[],pendingV3Disbursements=[];
  const blocked=new Set();
  for(const [signature,row] of Object.entries(state.collections||{})){
    if(!current.has(row?.mint)||state.v3Settlements?.[signature]?.status==='finalized')continue;
    blocked.add(row.mint);
    if(row.signature!==signature||row.scope!=='per-mint-v3'||row.cluster!=='devnet'||row.programId!==g.deployment.programId
      ||row.status!=='collected'||!row.onchainVerified||row.attribution!=='mint-verified'
      ||!Number.isSafeInteger(row.collectedLamports)||row.collectedLamports<=0)continue;
    pendingV3Settlements.push({mint:row.mint,collectionSignature:signature,claimId:row.claimId,
      amountLamports:String(row.collectedLamports),status:automaticSettlementEnabled?'ready-for-automatic-settlement':'awaiting-creator-signature'});
  }
  for(const [mint,intent] of current){
    const reservationId=found.get(intent);
    if(reservationId&&!blocked.has(mint))pendingV3Collections.push({mint,reservationId});
    if(env.FUNDED_V3_COLLECTION_ENABLED==='true')mints.push({mint,scope:'per-mint-v3',
      collectionStatus:paused.has(mint)?'collection-paused':blocked.has(mint)?'awaiting-automatic-settlement'
        :reservationId?'verification-pending':state.alerts?.['fee-collect:'+mint]?.status||'complete'});
  }
  if(env.FUNDED_V3_AUTO_DISBURSEMENT_ENABLED==='true'){
    const allowed=action=>action==='operations-payout'?env.FUNDED_V3_OPERATIONS_PAYOUT_ENABLED==='true'
      :action==='community-funding'?env.FUNDED_V3_COMMUNITY_FUNDING_ENABLED==='true'
      :['holder-reward-funding','creator-reward-funding'].includes(action)&&env.FUNDED_V3_CREATOR_REWARD_FUNDING_ENABLED==='true';
    // Each original is keyed by one native withdrawal. Preserve this producer's
    // membership rather than synthesizing a new combined payout.
    for(const entry of automaticV3Actions(state,'devnet'))if(current.has(entry.mint)&&allowed(entry.action))pendingV3Disbursements.push(entry);
    if(allowed('holder-reward-funding')){
      const ledger=await owned.rewardStore.read();
      for(const [signature,row] of Object.entries(state.v3HolderRewardFunding||{})){
        if(!current.has(row?.mint)||row.status!=='finalized'||!row.custodyEventId||row.collectionSignature!==signature)continue;
        const pool=ledger.rewardPools?.['v3:'+signature];
        if(!holderProjectionMatches(pool,row)||!ledger.programs?.[row.mint])
          pendingV3Disbursements.push({mint:row.mint,collectionSignature:signature,action:'holder-reward-funding'});
      }
    }
  }
  await generation.assertReleaseCurrent();
  assert.equal(requireOwnedCustodyHistoryReader(store),history);
  return{cluster:'devnet',automaticSettlementEnabled,pendingV3Collections,pendingV3Settlements,pendingV3Disbursements,
    minimumCollectionLamports:'10000000',mints,pendingSettlements:[]};
}
