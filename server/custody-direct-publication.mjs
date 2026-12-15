import assert from 'node:assert/strict';
import {isDeepStrictEqual as same} from 'node:util';
import {requireOwnedCustodyReservationRepository} from './postgres-store.mjs';
import {requireDevnetGenerationAdmission,requireDevnetGenerationSourceIdentity} from './devnet-generation-admission.mjs';
import {requireArchivedCustodyOriginal} from './custody-reservation-journal.mjs';
import {requireCustodyNativeTerminal} from './custody-native-proof.mjs';
import {directAdapter,directLedger} from './custody-standard-disbursement.mjs';
import {projectedStandardFunding} from './custody-standard-funding.mjs';
import {trackProcessOperation} from './process-lifecycle.mjs';

export function publishCustodyDirect({store,generation,original,proof}){
  return trackProcessOperation('custody-direct-publication',async()=>{
    const owned=requireDevnetGenerationAdmission(generation),g=owned.policy.generation;
    generation.assertStoreBindings({store});
    assert(owned.context.custodyBootstrap&&owned.store===store);
    const saved=requireArchivedCustodyOriginal(original,{store});
    const terminal=requireCustodyNativeTerminal(proof,{store,reservationId:saved.reservationId,messageHash:saved.messageHash,
      signature:saved.original.signature,wireHash:saved.original.wireHash});
    const e=terminal.nativeEvidence,d=saved.quote.nativeSource.v3Direct.descriptor,a=d.allocation;
    assert(saved.request.adapter.kind===directAdapter&&saved.quote.activeGeneration&&terminal.outcome==='succeeded'
      &&e?.kind==='exact-standard-direct-sol-v1'&&same(e.allocation,d)&&e.proof.signature===terminal.signature);
    const repo=requireOwnedCustodyReservationRepository(store);
    const row=await repo.read({genesisHash:g.genesisHash,authority:g.deployment.authority,reservationId:saved.reservationId});
    assert(row?.terminal?.outcome==='succeeded'&&row.terminal.proofHash===terminal.proofHash&&same(row.terminal.nativeEvidence,e));
    const binding=requireDevnetGenerationSourceIdentity(await generation.inspectSource({source:{kind:'protected-v3-launch',mint:d.mint}}));
    assert(binding.generation===generation&&binding.sourceHash===d.sourceHash&&binding.generationIdentityDigest===d.generationIdentityDigest);
    const source=d.collection.signature,{ledger,id,level}=directLedger(a.kind,source);
    const receipt={...e.proof,status:'finalized',collectionSignature:source,custodyReservationId:saved.reservationId,
      finalizedAt:new Date(e.proof.blockTime*1000).toISOString(),...(level?{level}:{})};
    await generation.assertReleaseCurrent();
    await store.update(state=>{
      assert.equal(requireOwnedCustodyReservationRepository(store),repo);
      const actual=projectedStandardFunding({g,binding,env:owned.context.env,sourceHash:binding.sourceHash,launch:state.launches[d.mint],
        collection:state.collections[source],settlement:state.v3Settlements[source],kind:a.kind});
      assert(same(actual.descriptor,d),'The allocation changed after this original was archived.');
      state[ledger]||={};
      for(const bucket of ['v3CreatorWalletPayout','v3ReferralPayouts','v3OperationsPayout','v3CommunityFunding','v3HolderRewardFunding','v3CreatorRewardFunding']){
        for(const [key,item] of Object.entries(state[bucket]||{})){
          if(bucket===ledger&&key===id)continue;
          assert(item?.signature!==receipt.signature&&item?.withdrawal!==receipt.withdrawal&&item?.custodyReservationId!==saved.reservationId
            &&(!receipt.approval||item?.approval!==receipt.approval));
          if(bucket===ledger&&(key===source||key.startsWith(source+':')||item?.collectionSignature===source||item?.batch?.sources?.some(entry=>entry.source===source)))
            assert(level&&[1,2,3].includes(item?.level)&&item.level!==level&&key===source+':'+item.level,'A separate original already holds this allocation.');
        }
      }
      if(Object.hasOwn(state[ledger],id))assert(same(state[ledger][id],receipt),'A direct receipt cannot be replaced.');
      else state[ledger][id]=receipt;
    });
  });
}
