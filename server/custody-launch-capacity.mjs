import assert from 'node:assert/strict';
import * as factory from './postgres-store.mjs';
import {custodyHash,requireCustodyNativeBalance} from './custody-native-costs.mjs';
import {requireCustodyPayerBudgets} from './custody-budget-policy.mjs';
import {requireDevnetGenerationAdmission} from './devnet-generation-admission.mjs';
import {assertDevnetGenerationStateCurrent} from './devnet-generation-registry.mjs';
const launchBudgetWork=new WeakSet(),launchBudgets=new WeakMap();
export const isStandardLaunchBudgetInspection=work=>launchBudgetWork.has(work);
// A pre-creation readiness check under the same operator + payer locks as
// reservation. This read-only observation cannot reserve or sign anything.
export function inspectStandardVaultBudget(options){return inspectLaunchVaultBudget(options,'standard-v3-launch-send');}
export function inspectPromotionVaultBudget(options){return inspectLaunchVaultBudget(options,'promotion-v3-launch-send');}
async function inspectLaunchVaultBudget({store,generation,balance,maximumDebitLamports,heldId=null},sendKind){
 const {context,policy}=requireDevnetGenerationAdmission(generation),{authority}=policy.generation.deployment;
 assert(context.custodyBootstrap&&context.store===store&&Number.isSafeInteger(maximumDebitLamports)&&maximumDebitLamports>0);
 const bank=requireCustodyNativeBalance(balance,{store,authority}),repo=factory.requireOwnedCustodyReservationRepository(store);
 const inspect=({row,metadata,generationState})=>{
  assertDevnetGenerationStateCurrent(context,{devnetGenerations:{active:generationState}});
  if(heldId){
   const own=metadata.find(r=>r.launchHold?.preparationId===heldId);
   assert(own?.authority===authority&&own.launchHold.kind===sendKind&&BigInt(own.maximumAuthorityDebitLamports)>=BigInt(maximumDebitLamports),'Retained Standard vault capacity unavailable.');
  }
  requireCustodyPayerBudgets({liabilities:[{payer:authority,maximumDebitLamports:String(maximumDebitLamports),floorLamports:'3000000000',floorComparison:'gte'}],
   balances:[bank],metadata,includeNew:!heldId});
  return {row,facts:true};
 };
 launchBudgetWork.add(inspect);
 const scope={authority,genesisHash:policy.generation.genesisHash,reservationId:custodyHash({domain:'standard-vault-budget',authority})};
 assert(await repo.inspectSourceAdmission(scope,inspect));assert.equal(factory.requireOwnedCustodyReservationRepository(store),repo);
 const capacity=Object.freeze({maximumAuthorityDebitLamports:String(maximumDebitLamports)});
 if(!heldId)launchBudgets.set(capacity,({row,metadata,generationState})=>{
  assert.equal(factory.requireOwnedCustodyReservationRepository(store),repo);
  const g=policy.generation;
  assert(row.kind===sendKind&&row.maximumAuthorityDebitLamports===capacity.maximumAuthorityDebitLamports
   &&row.binding.authority===authority&&row.binding.genesisHash===g.genesisHash&&row.binding.generationId===g.generationId
   &&row.binding.generationIdentityDigest===generation.publicDescriptor().generationIdentityDigest,'Standard launch hold binding differs.');
  inspect({row,metadata,generationState});
 });
 return capacity;
}
export function requireStandardVaultCapacity(capacity,locked){
 const validate=launchBudgets.get(capacity);assert(validate,'Actual Standard vault balance required.');
 launchBudgets.delete(capacity);validate(locked);
}
