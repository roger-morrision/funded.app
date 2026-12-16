// A terminal can outlive the process that committed it. Reconstruct the exact
// allocation from the private archive and publish it idempotently on recovery.
import assert from 'node:assert/strict';
import {isDeepStrictEqual as same} from 'node:util';
import {requirePostgresStoreIdentity,requireOwnedCustodyReservationRepository,requireOwnedWalletReferralIdentityRepository} from './postgres-store.mjs';
import {requireDevnetGenerationAdmission,requireDevnetGenerationSourceIdentity} from './devnet-generation-admission.mjs';
import {devnetGenerationDigest as hash} from './devnet-generation-policy.mjs';
import {requireArchivedCustodyOriginal} from './custody-reservation-journal.mjs';
import {requireCustodyNativeTerminal} from './custody-native-proof.mjs';
import {recordedSettlementPins} from './custody-native-v3-settlement-adapter.mjs';
import {v3AllocationPlan} from './v3-allocation-plan.mjs';
import {verifyPromotionSourceEligibility,requirePromotionSourceEligibility} from './custody-launch-promotion-source.mjs';
import {canonicalLaunchPolicy} from '../launch-policy-auth.js';
import {trackProcessOperation} from './process-lifecycle.mjs';

function firstClaim(state,mint){
  const first=Object.values(state.v3Settlements||{}).filter(r=>r?.mint===mint&&r.position?.settledBeforeLamports==='0');
  assert.equal(first.length,1,'A unique first qualified settlement is required.');
  return first[0];
}

export function publishCustodyV3Settlement(options){
  return trackProcessOperation('custody-v3-settlement-publication',async()=>{
    assert(Object.keys(options).sort().join('|')==='generation|original|proof|store');
    const {store,generation}=options,owned=requireDevnetGenerationAdmission(generation),g=owned.policy.generation;
    generation.assertStoreBindings({store});assert(owned.context.custodyBootstrap&&requirePostgresStoreIdentity(store)===requirePostgresStoreIdentity(owned.store));
    const original=requireArchivedCustodyOriginal(options.original,{store});
    const terminal=requireCustodyNativeTerminal(options.proof,{store,reservationId:original.reservationId,
      messageHash:original.messageHash,wireHash:original.original.wireHash,signature:original.original.signature});
    const evidence=terminal.nativeEvidence;
    assert(original.quote.activeGeneration&&original.request.adapter.kind==='v3-settlement-sol'&&terminal.outcome==='succeeded'
      &&evidence?.kind==='exact-v3-settlement-sol-v1'&&same(evidence.source,original.quote.nativeSource.v3Settlement.source));
    const {source,proof,allocationPlan}=evidence,{pins}=source,{mint,collectionSignature,creator,programId,programDataSha256}=pins;
    const repository=requireOwnedCustodyReservationRepository(store),referrals=requireOwnedWalletReferralIdentityRepository(store);
    const read=reservationId=>repository.read({genesisHash:g.genesisHash,authority:g.deployment.authority,reservationId});
    const row=await read(original.reservationId);
    assert(row?.terminal?.outcome==='succeeded'&&row.terminal.proofHash===terminal.proofHash&&same(row.terminal.nativeEvidence,evidence)
      &&row.original?.signature===proof.signature&&row.original.wireHash===terminal.wireHash,'Exact committed settlement terminal required.');
    await generation.assertReleaseCurrent();
    const scope=requireDevnetGenerationSourceIdentity(await generation.inspectSource({source:{kind:'protected-v3-launch',mint}}));
    assert(scope.generation===generation&&scope.sourceHash===source.sourceHash&&scope.generationIdentityDigest===source.generationIdentityDigest);
    let paidCap,paid,pinsPaid;
    if(source.promotion){
      assert(source.promotionAgency&&source.promotionTerms&&!source.standardAgency);pinsPaid={context:owned.context,generation,mint,sourceHash:scope.sourceHash};paidCap=await verifyPromotionSourceEligibility(pinsPaid);paid=requirePromotionSourceEligibility(paidCap,pinsPaid);
      assert(paid.descriptor.promotion&&same(paid.descriptor.promotion,source.promotion)&&same(paid.terms.promotionAgency,source.promotionAgency)&&same(paid.terms.policy,source.promotionTerms),'Published paid settlement source differs.');
    }else assert(!source.promotionAgency&&!source.promotionTerms,'Mixed paid settlement publication refused.');
    const binding={generationId:g.generationId,generationIdentityDigest:scope.generationIdentityDigest};
    let first,qualifiedAtMs=proof.blockTime*1000;
    assert(Number.isSafeInteger(qualifiedAtMs)&&qualifiedAtMs>0,'Finalized settlement qualification time required.');
    if(proof.position.settledBeforeLamports!=='0'){
      // A projected row is only a lookup key. Take the cutoff from its actual
      // committed native first claim, never the editable referral array.
      first=firstClaim(await store.read(),mint);
      const initial=await read(first.custodyReservationId),prior=initial?.terminal?.nativeEvidence;
      assert(initial?.terminal?.outcome==='succeeded'&&prior?.kind==='exact-v3-settlement-sol-v1'
        &&prior.source.sourceHash===source.sourceHash&&prior.source.generationIdentityDigest===source.generationIdentityDigest
        &&prior.source.pins.mint===mint&&prior.source.pins.creator===creator&&prior.proof.position.settledBeforeLamports==='0'
        &&prior.proof.signature===first.settlementSignature&&prior.proof.slot<=proof.slot,'Prior native first settlement required.');
      if(source.promotion)assert(same(prior.source.promotion,source.promotion)&&same(prior.source.promotionAgency,source.promotionAgency)&&same(prior.source.promotionTerms,source.promotionTerms)&&!prior.source.standardAgency,'First paid settlement mode/source differs.');
      qualifiedAtMs=prior.proof.blockTime*1000;
    }
    const snapshot=await referrals.readUpline({binding,wallet:creator,qualifiedAtMs});
    const facts=referrals.inspectUpline(snapshot);
    assert(same(facts.binding,binding)&&facts.wallet===creator&&facts.qualifiedAtMs===qualifiedAtMs);
    if(first)assert(first.referralSnapshotHash===facts.snapshotHash&&same(first.referralUpline,facts.upline),'The original referral snapshot differs.');
    const publication={...proof,programId,collectionSignature,settlementSignature:proof.signature,status:'finalized',
      approvedHash:programDataSha256,finalizedAt:new Date(proof.blockTime*1000).toISOString(),custodyReservationId:original.reservationId,
      referralQualifiedAtMs:qualifiedAtMs,referralSnapshotHash:facts.snapshotHash,referralUplineStatus:facts.status,
      referralUpline:facts.upline,allocationPlan};
    await generation.assertReleaseCurrent();
    return store.update(state=>{
      assert.equal(requireOwnedCustodyReservationRepository(store),repository);
      assert(same(referrals.inspectUpline(snapshot),facts));
      assert(same(recordedSettlementPins(state,g,mint,collectionSignature),pins)&&hash(state.collections[collectionSignature])===source.collectionHash);
      const launch=state.launches[mint];
      if(source.promotion)assert(same(requirePromotionSourceEligibility(paidCap,pinsPaid),paid)&&same(canonicalLaunchPolicy(launch),source.promotionTerms)&&same(launch.marketingAgency,source.marketingAgency),'Paid settlement captured policy changed.');
      if(source.standardAgency)assert(same(launch.marketingAgency,source.marketingAgency),'Standard agency beneficiary selection changed.');
      assert(same(launch.pumpFeeRoute.protocolSplit,source.terms.pumpFeeRoute.protocolSplit)&&same(launch.feeDistribution,source.terms.feeDistribution)
        &&same(v3AllocationPlan({launch,settlement:publication}),allocationPlan),'The immutable settlement allocation changed.');
      if(first)assert(same(firstClaim(state,mint),first));
      state.v3Settlements||={};
      for(const [id,existing] of Object.entries(state.v3Settlements)){
        if(id===collectionSignature)continue;
        assert(existing?.collectionSignature!==collectionSignature&&existing?.claimId!==proof.claimId&&existing?.settlementSignature!==proof.signature);
        if(existing?.mint===mint)assert(existing.position?.settledBeforeLamports!==proof.position.settledBeforeLamports);
      }
      if(Object.hasOwn(state.v3Settlements,collectionSignature)){
        assert(same(state.v3Settlements[collectionSignature],publication),'An existing settlement cannot be replaced.');
      }else state.v3Settlements[collectionSignature]=structuredClone(publication);
      return structuredClone(publication);
    });
  });
}
