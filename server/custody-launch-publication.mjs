// Acknowledged private vault success and the original atomic reserve must both
// precede publication. An interrupted publication can be retried without signing.
import assert from 'node:assert/strict';
import {isDeepStrictEqual as same} from 'node:util';
import {randomUUID} from 'node:crypto';
import {requireDevnetGenerationAdmission} from './devnet-generation-admission.mjs';
import {requireOwnedCustodyReservationRepository,requireOwnedLaunchSetupRepository} from './postgres-store.mjs';
import {requireLaunchSetupCommit} from './postgres/launch-setup.mjs';
import {requireArchivedCustodyOriginal} from './custody-reservation-journal.mjs';
import {requireCustodyNativeTerminal} from './custody-native-proof.mjs';
import {custodyHash} from './custody-native-costs.mjs';
import {verifyRewardVaultSetupEligibility,requireRewardVaultSetupEligibility} from './custody-launch-setup-eligibility.mjs';
import {readCommunityReserveStatus} from './community-reserve-status.mjs';
import {newLaunchProtection,registerLaunchProtection} from './launch-protections.mjs';
import {publicMetadata} from './devnet-metadata.mjs';
import {buildFeeDistributionPolicy} from '../distribution-policy.js';
import {buildSolClaimPolicy} from '../sol-claim-policy.js';
import {fundedCommunityAirdropPolicy} from '../airdrop-policy.js';
import {canonicalLaunchPolicy} from '../launch-policy-auth.js';
import {metadataStatementHash} from '../atomic-launch-authorization.js';
import {hasPromotionPublication,requirePromotionPublication} from './custody-launch-promotion-publication.mjs';

const publications=new WeakMap();
export function requireStandardAgencyPublication(record,context,creation){
 if(hasPromotionPublication(record))return requirePromotionPublication(record,context,creation);
 const saved=publications.get(record);
 assert(saved&&saved.context===context&&saved.creation===creation&&same(saved.snapshot,record),'Actual completed Standard agency vault publication required.');
}
function recordFor(row,proof,metadata,facts,reserve){
 const terms=row.canonicalPolicy,router=proof.creator,signature=proof.signature,allocationPercent=terms.communityAllocation;
 const feeDistribution=buildFeeDistributionPolicy({...terms,feeRouterAddress:router},{fundedSplit:terms.protocolSplit});
 const record={...proof,creatorWallet:row.creator,launchProtection:newLaunchProtection(proof),
  ...(facts.developerTokenLock?{developerLockSeconds:terms.developerLockSeconds,developerTokenLock:facts.developerTokenLock}:{}),
  launchServiceFee:facts.feeReceipt,metadataUri:proof.uri,description:metadata.description,imageUri:publicMetadata(metadata).image,
  website:metadata.website,twitter:metadata.x,telegram:metadata.telegram,discord:metadata.discord,
  communityAllocation:allocationPercent,communityAirdrop:fundedCommunityAirdropPolicy({allocationPercent,supply:1000000000,
   receipt:{atomic:true,signature,vault:reserve.vault,fundedTokens:Number(reserve.fundedTokens)}}),
  communityReserve:{vault:reserve.vault,tokenAccount:reserve.tokenAccount,fundingSignature:signature,fundedTokens:reserve.fundedTokens,verified:true,atomicWithPumpLaunch:true},
  feeDistribution,marketingAgency:terms.marketingAgency,
  solClaim:{...buildSolClaimPolicy({handle:'',percent:0,feeRouterAddress:router}),forwardingStatus:'not-selected'},
  pumpFeeRoute:{percent:100,router,scope:'per-mint-v3',verified:true,transaction:signature,programId:terms.feeRouterProgramId,
   initialAuthority:terms.feeRouterInitialAuthority,protocolSplit:terms.protocolSplit},
  policyStatement:row.registration.policyStatement,policySignature:row.registration.policySignature,id:'launch-'+randomUUID(),updatedAt:new Date().toISOString()};
 assert(same(canonicalLaunchPolicy(record),terms),'Published Standard launch terms differ from the creator original.');
 return record;
}
export async function publishStandardAgencyLaunch({store,generation,original,proof}){
 const {context}=requireDevnetGenerationAdmission(generation);
 assert.equal(context.store,store);generation.assertStoreBindings({store,rewardStore:context.rewardStore});
 const archived=requireArchivedCustodyOriginal(original,{store});
 const terminal=requireCustodyNativeTerminal(proof,{store,reservationId:archived.reservationId,messageHash:archived.messageHash,
  wireHash:archived.original.wireHash,signature:archived.original.signature,quoteHash:custodyHash(archived.quote)});
 const facts=archived.quote.nativeSource?.setup;
 assert(archived.quote.activeGeneration&&archived.request.adapter.kind==='reward-vault-v1'&&facts?.standardAgency===true
  &&terminal.outcome==='succeeded'&&terminal.nativeEvidence.nativeRewardOriginalVerified===true&&terminal.transactionSlot>facts.native.slot,
  'Exact approved Standard launch and successful native vault original required.');
 const {mint,setupId,binding}=facts,source={kind:'protected-v3-launch',mint};
 assert(same(archived.request.sources,[{kind:'protected-v3-launch-setup',mint,sourceHash:setupId}])&&archived.request.adapter.input.mint===mint);
 const sealed=await requireOwnedCustodyReservationRepository(store).read({genesisHash:archived.genesisHash,authority:archived.authority,reservationId:archived.reservationId});
 assert(sealed?.terminal?.proofHash===terminal.proofHash&&sealed.terminal.outcome==='succeeded'&&same(sealed.original,archived.original)
  &&same(sealed.request,archived.request)&&same(sealed.quote,archived.quote),'Acknowledged original vault terminal required.');
 const checkSource=async()=>{
  const current=await generation.inspectSource({source});
  if(facts.developerTokenLock)assert(same((await store.read()).launches?.[mint]?.developerTokenLock,facts.developerTokenLock),'Published developer lock differs from the original.');
  assert(current.launchPolicyHash===facts.launchPolicyHash&&current.preparationId===facts.preparationId&&same(current.native,facts.native),'Existing Standard launch differs from the retained original.');
 };
 if((await store.read()).launches?.[mint])return checkSource();
 const pins={context,mint,setupId},eligibility=await verifyRewardVaultSetupEligibility(pins);
 assert(same(requireRewardVaultSetupEligibility(eligibility,pins),facts),'Standard setup facts changed before publication.');
 const repository=requireOwnedLaunchSetupRepository(store);
 const result=await repository.read({mint,generationId:binding.generationId,generationIdentityDigest:binding.generationIdentityDigest});
 const row=requireLaunchSetupCommit(result.receipt,repository);
 assert(row?.setupId===setupId&&row.launchPolicyHash===facts.launchPolicyHash&&same(row.native,facts.native));
 const created=await generation.verifyNativeCreation({mint,signature:row.native.signature,expectedKind:source.kind});
 const verified=await generation.verifyRegistrationPolicy({creation:created.creation,record:row.registration});
 assert.equal(verified.launchPolicyHash,facts.launchPolicyHash);
 const metadata=await store.readMetadata(mint);assert(metadata&&await metadataStatementHash(metadata)===facts.metadataStatementHash);
 const connection=Object.create(context.connection);
 connection.getAccountInfo=async address=>{
  const snapshot=await context.connection.getAccountInfoAndContext(address,{commitment:'finalized',minContextSlot:terminal.transactionSlot});
  assert(Number.isSafeInteger(snapshot?.context?.slot)&&snapshot.context.slot>=terminal.transactionSlot,'Fresh community reserve account required.');
  return snapshot.value;
 };
 const reservedTokens=row.canonicalPolicy.communityAllocation*10000000;
 const reserve=await readCommunityReserveStatus({connection,programId:binding.programId,authority:binding.authority,fundingAuthority:row.creator,mint,
  reservedTokens,fundingSignature:row.native.signature});
 assert(reserve.verified&&reserve.status==='funded'&&reserve.fundingSignature===row.native.signature&&BigInt(reserve.fundedTokens)===BigInt(reservedTokens),'Exact finalized Standard community reserve required.');
 const record=recordFor(row,created.proof,metadata,facts,reserve);
 await generation.assertReleaseCurrent();
 await store.update(state=>{
  requireRewardVaultSetupEligibility(eligibility,pins);
  if(state.launches[mint]){
   assert(state.launches[mint].signature===record.signature&&state.launches[mint].policyStatement===record.policyStatement,'Concurrent Standard publication differs.');
   return;
  }
  registerLaunchProtection(state,record);state.launches[mint]=record;
  publications.set(record,{context,creation:created.creation,snapshot:structuredClone(record)});
  generation.bindRegisteredSource(state,{creation:created.creation,record,kind:source.kind});
  state.communityReserveReceipts||={};
  state.communityReserveReceipts[mint]={signature:record.signature,creatorWallet:row.creator,recordedAt:record.updatedAt};
 });
 await checkSource();
}
