// The committed private event is the only authority. The regular PG receipt
// and the holder pool are replayable projections, never new spending grants.
import assert from 'node:assert/strict';
import {isDeepStrictEqual as same} from 'node:util';
import {requireOwnedCustodyReservationRepository} from './postgres-store.mjs';
import {requireDevnetGenerationAdmission,requireDevnetGenerationSourceIdentity} from './devnet-generation-admission.mjs';
import {createGenerationRewardBoundary} from './devnet-generation-reward-boundary.mjs';
import {requireCustodyManagedFundingEvidence} from './custody-managed-funding.mjs';
import {requireAutomaticRewardStoreIdentity} from './automatic-reward-store.mjs';
import {projectedStandardFunding} from './custody-standard-funding.mjs';
import {v3RewardFundingDestination} from './v3-reward-funding-destination.mjs';
import {excludedHolderWallets} from './reward-scheduler.mjs';
import {AUTOMATIC_REWARDS} from '../automatic-rewards.js';
import {trackProcessOperation} from './process-lifecycle.mjs';
import {creatorRewardHolderLamports} from './v3-reward-funding-records.mjs';

function verifyReceipt(row,event){
  const d=row?.quote?.nativeSource?.v3Funding?.descriptor,e=row?.terminal?.nativeEvidence,proof=e?.proof;
  assert(row?.request.adapter.kind==='v3-reward-funding-sol'&&row.quote.activeGeneration&&d?.standard
    &&row.terminal?.outcome==='succeeded'&&row.terminal.proofHash===event.terminalProofHash&&same(row.fundingEvent,event)
    &&row.original.signature===event.signature&&row.original.wireHash===event.wireHash&&row.messageHash===event.messageHash);
  assert(e.kind==='exact-v3-allocation-funding-v1'&&same(e.allocation,d)&&event.eventId==='custody-v3-funded:'+d.intentHash);
  const a=d.allocation;
  assert(proof?.cluster==='devnet'&&proof.genesisHash===d.genesisHash&&proof.programId===d.programId&&proof.mint===d.mint
    &&proof.signature===event.signature&&proof.slot===event.transactionSlot&&proof.slot>=d.settlement.slot
    &&Number.isSafeInteger(proof.blockTime)&&proof.blockTime>0&&proof.authorization==='immutable-mint-automation'
    &&proof.category===a.category&&proof.beneficiary===a.beneficiary&&proof.amount===a.amount&&proof.holderAmount===a.holderAmount
    &&proof.recipient===a.recipient&&proof.balanceDeltaVerified===true&&event.amount===a.amount&&event.kind===a.kind);
  return{d,receipt:{...proof,status:'finalized',finalizedAt:new Date(proof.blockTime*1000).toISOString(),
    collectionSignature:event.collectionSignature,custodyReservationId:event.reservationId,custodyEventId:event.eventId}};
}

function checkSource(state,owned,event,d){
  const {mint,collectionSignature:id}=event;
  const projected=projectedStandardFunding({g:owned.policy.generation,binding:d,env:owned.context.env,sourceHash:event.sourceHash,
    launch:state.launches[mint],collection:state.collections[id],settlement:state.v3Settlements[id],kind:event.kind});
  assert(same(projected.descriptor,d),'Funding projection differs from the original native allocation.');
}

function projectReceipt(state,ledger,id,receipt){
  state[ledger]||={};
  for(const bucket of ['v3CommunityFunding','v3HolderRewardFunding','v3CreatorRewardFunding']){
    for(const [key,row] of Object.entries(state[bucket]||{})){
      if(bucket===ledger&&key===id)continue;
      assert(row?.signature!==receipt.signature&&row?.withdrawal!==receipt.withdrawal&&row?.custodyEventId!==receipt.custodyEventId
        &&row?.custodyReservationId!==receipt.custodyReservationId,'Funding original already belongs to another receipt.');
      // An X-only creator-reward row carries no holder share, so it does not own the holder obligation.
      if(bucket===ledger||ledger==='v3HolderRewardFunding'&&bucket==='v3CreatorRewardFunding'
        &&creatorRewardHolderLamports(row,state.v3Settlements?.[id]?.allocationPlan?.creatorDirected)>0n)
        assert(key!==id&&!key.startsWith(id+':')&&row?.collectionSignature!==id
          &&!row?.batch?.sources?.some(entry=>entry.source===id),'A prior funding obligation cannot be reallocated.');
    }
  }
  if(Object.hasOwn(state[ledger],id))assert(same(state[ledger][id],receipt),'Funding history conflicts with its original.');
  else state[ledger][id]=structuredClone(receipt);
}

async function projectPool({owned,store,generation,event,d,receipt,evidence,activatedAt}){
  const {rewardStore}=owned;
  const boundary=createGenerationRewardBoundary({generation,applicationStore:store,rewardStore});
  const identity=requireAutomaticRewardStoreIdentity(rewardStore);
  const current=async()=>{
    assert.equal(boundary.begin(),generation);
    assert.equal(requireAutomaticRewardStoreIdentity(rewardStore),identity);
    assert(same(requireCustodyManagedFundingEvidence(evidence,{store,generation}),event));
    await generation.assertReleaseCurrent();
    const state=await store.read();
    checkSource(state,owned,event,d);
    assert(same(state.v3HolderRewardFunding?.[event.collectionSignature],receipt));
  };
  await current();
  assert(Number.isSafeInteger(activatedAt)&&activatedAt>0&&receipt.blockTime>=activatedAt);
  const mint=d.mint,id='v3:'+event.collectionSignature;
  const pool={id,mint,kind:'holder',asset:'SOL',amount:event.amount,fundedAt:receipt.blockTime,fundingSignature:event.signature,
    balanceDeltaVerified:true,eventId:event.eventId,custodyReservationId:event.reservationId};
  await rewardStore.transaction(async state=>{
    await current();
    assert(state.devnetGeneration?.generationIdentityDigest===d.generationIdentityDigest,'Holder FILE generation changed.');
    state.programs||={};state.rewardPools||={};
    const {periodSeconds,sampleIntervalSeconds}=AUTOMATIC_REWARDS;
    const prior=state.programs[mint];
    if(prior){
      assert(prior.mint===mint&&prior.asset==='SOL'&&prior.kind==='holder'&&prior.activatedAt===activatedAt
        &&prior.eligibilityPolicy==='usd-20-hourly-v1'&&prior.periodSeconds===periodSeconds
        &&prior.sampleIntervalSeconds===sampleIntervalSeconds&&prior.excludedWallets.includes(event.recipient),
      'An existing holder policy cannot be replaced by receipt replay.');
    }else{
      const now=Math.floor(Date.now()/1000);
      state.programs[mint]={mint,enabled:true,asset:'SOL',kind:'holder',periodSeconds,sampleIntervalSeconds,payoutDelaySeconds:0,
        activatedAt,firstPeriodStart:Math.ceil(Math.max(activatedAt,receipt.blockTime,now)/periodSeconds)*periodSeconds,
        eligibilityPolicy:'usd-20-hourly-v1',qaMinimums:null,excludedWallets:excludedHolderWallets(mint,[event.recipient]),updatedAt:new Date().toISOString()};
    }
    for(const [key,entry] of Object.entries(state.rewardPools)){
      if(key!==id)assert(entry?.fundingSignature!==event.signature&&entry?.eventId!==event.eventId&&entry?.custodyReservationId!==event.reservationId);
    }
    if(Object.hasOwn(state.rewardPools,id)){
      const existing=state.rewardPools[id];
      for(const [name,value] of Object.entries(pool))assert.equal(existing[name],value,'Holder pool funding identity differs.');
    }else{
      assert(!Object.values(state.schedules||{}).some(schedule=>schedule?.poolIds?.includes(id)),'Assigned funding cannot be restored as available.');
      state.rewardPools[id]={...pool,status:'available'};
    }
    await current();
  });
  await current();
}

export function projectCustodyManagedReward({store,generation,evidence}){
  return trackProcessOperation('custody-managed-reward-projection',async()=>{
    const event=requireCustodyManagedFundingEvidence(evidence,{store,generation});
    const owned=requireDevnetGenerationAdmission(generation),g=owned.policy.generation;
    generation.assertStoreBindings({store,rewardStore:owned.rewardStore});
    assert(owned.context.custodyBootstrap&&owned.store===store&&event.generationIdentityDigest===generation.publicDescriptor().generationIdentityDigest);
    await generation.assertReleaseCurrent();
    const row=await requireOwnedCustodyReservationRepository(store).read({genesisHash:g.genesisHash,authority:g.deployment.authority,reservationId:event.reservationId});
    const {d,receipt}=verifyReceipt(row,event),inspected=await generation.inspectSource({source:event.source});
    const source=requireDevnetGenerationSourceIdentity(inspected);
    assert(source.generation===generation&&source.sourceHash===d.sourceHash&&d.sourceHash===event.sourceHash);
    const {ledger}=v3RewardFundingDestination(event.kind),id=event.collectionSignature;
    await generation.assertReleaseCurrent();
    const activatedAt=await store.update(state=>{
      checkSource(state,owned,event,d);
      projectReceipt(state,ledger,id,receipt);
      return Number(state.launches[event.mint].createdTimestamp);
    });
    await generation.assertReleaseCurrent();
    assert(same((await store.read())[ledger]?.[id],receipt));
    if(event.kind==='holder-reward')await projectPool({owned,store,generation,event,d,receipt,evidence,activatedAt});
  });
}
