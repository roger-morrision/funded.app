// Select actual private setup facts without widening managed-source admission.
import assert from 'node:assert/strict';
import {requireOwnedLaunchSetupRepository} from './postgres-store.mjs';
import {requireLaunchSetupCommit} from './postgres/launch-setup.mjs';
import {requireDevnetGenerationAdmission,requireDevnetGenerationSourceIdentity} from './devnet-generation-admission.mjs';
import {verifyRewardVaultSetupEligibility,requireRewardVaultSetupEligibility} from './custody-launch-setup-eligibility.mjs';

export async function resolveCustodyRewardPreparationSource({store,generation,mint}){
 const owned=requireDevnetGenerationAdmission(generation),binding=generation.publicDescriptor(),repository=requireOwnedLaunchSetupRepository(store);
 generation.assertStoreBindings({store});assert.equal(owned.store,store,'Actual primary preparation store required.');
 const result=await repository.read({mint,generationId:binding.generationId,generationIdentityDigest:binding.generationIdentityDigest}),row=requireLaunchSetupCommit(result.receipt,repository);
 if(row){
  const pins={context:owned.context,mint,setupId:row.setupId},cap=await verifyRewardVaultSetupEligibility(pins),facts=requireRewardVaultSetupEligibility(cap,pins);
  return{kind:'protected-v3-launch-setup',sourceHash:facts.setupId,nativeSlot:facts.native.slot,generation,generationIdentityDigest:binding.generationIdentityDigest};
 }
 const inspected=await generation.inspectSource({source:{kind:'protected-v3-launch',mint}}),scope=requireDevnetGenerationSourceIdentity(inspected);
 assert.equal(scope.generation,generation);return{...scope,kind:'protected-v3-launch'};
}
