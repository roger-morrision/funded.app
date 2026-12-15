// The paid branch publishes only after the same owned vault original has an
// acknowledged native success and the original atomic reserve remains funded.
import assert from 'node:assert/strict';
import {isDeepStrictEqual as same} from 'node:util';
import {randomUUID} from 'node:crypto';
import {launchServiceExact as exact} from './custody-launch-service-quote.mjs';
import {devnetGenerationDigest} from './devnet-generation-policy.mjs';
import {verifyPromotionSetupEligibility,requirePromotionSetupEligibility} from './custody-launch-promotion-setup.mjs';
const publications=new WeakMap();
export const hasPromotionPublication=record=>publications.has(record);
export function requirePromotionPublication(record,context,creation){
 const saved=publications.get(record);assert(saved&&saved.context===context&&saved.creation===creation&&same(saved.snapshot,record),'Actual completed private promotion vault publication required.');
}
export async function publishPromotionLaunch(options){
 const {store,generation,original,proof}=exact(options,['store','generation','original','proof']);
 const [{requireDevnetGenerationAdmission},{requireOwnedCustodyReservationRepository,requireOwnedLaunchSetupRepository},{requireLaunchSetupCommit},{requireArchivedCustodyOriginal},
  {requireCustodyNativeTerminal},{custodyHash},{readCommunityReserveStatus},{newLaunchProtection,registerLaunchProtection},{publicMetadata},
  {buildFeeDistributionPolicy},{buildSolClaimPolicy},{fundedCommunityAirdropPolicy},{canonicalLaunchPolicy},{metadataStatementHash}]=await Promise.all([
  import('./devnet-generation-admission.mjs'),import('./postgres-store.mjs'),import('./postgres/launch-setup.mjs'),import('./custody-reservation-journal.mjs'),import('./custody-native-proof.mjs'),import('./custody-native-costs.mjs'),
  import('./community-reserve-status.mjs'),import('./launch-protections.mjs'),import('./devnet-metadata.mjs'),import('../distribution-policy.js'),import('../sol-claim-policy.js'),import('../airdrop-policy.js'),import('../launch-policy-auth.js'),import('../atomic-launch-authorization.js')]);
 const {context}=requireDevnetGenerationAdmission(generation);assert.equal(context.store,store);generation.assertStoreBindings({store,rewardStore:context.rewardStore});
 const archived=requireArchivedCustodyOriginal(original,{store}),terminal=requireCustodyNativeTerminal(proof,{store,reservationId:archived.reservationId,messageHash:archived.messageHash,wireHash:archived.original.wireHash,signature:archived.original.signature,quoteHash:custodyHash(archived.quote)}),facts=archived.quote.nativeSource?.setup;
 assert(archived.quote.activeGeneration&&archived.request.adapter.kind==='reward-vault-v1'&&facts?.promotionAgency===true&&!Object.hasOwn(facts,'standardAgency')&&terminal.outcome==='succeeded'&&terminal.nativeEvidence.nativeRewardOriginalVerified===true&&terminal.transactionSlot>facts.native.slot,'Exact private promotion and successful native vault original required.');
 const {mint,setupId,binding}=facts,source={kind:'protected-v3-launch',mint};
 assert(same(archived.request.sources,[{kind:'protected-v3-launch-setup',mint,sourceHash:setupId}])&&archived.request.adapter.input.mint===mint,'Original promotion setup scope differs.');
 const sealed=await requireOwnedCustodyReservationRepository(store).read({genesisHash:archived.genesisHash,authority:archived.authority,reservationId:archived.reservationId});
 assert(sealed?.terminal?.proofHash===terminal.proofHash&&sealed.terminal.outcome==='succeeded'&&same(sealed.original,archived.original)&&same(sealed.request,archived.request)&&same(sealed.quote,archived.quote),'Acknowledged original promotion vault terminal required.');
 const checkSource=async()=>{
  const current=await generation.inspectSource({source}),record=(await store.read()).launches?.[mint];
  assert(current.launchPolicyHash===facts.launchPolicyHash&&current.preparationId===facts.preparationId&&same(current.native,facts.native)&&current.promotionReceiptHash===facts.promotionReceiptHash
   &&same(record?.creatorLaunchBurn?.receipt,facts.burnReceipt)&&devnetGenerationDigest(facts.burnReceipt)===facts.promotionReceiptHash,'Published promotion differs from its retained original receipt.');
 };
 if((await store.read()).launches?.[mint])return checkSource();
 const pins={context,mint,setupId},eligibility=await verifyPromotionSetupEligibility(pins);assert(same(requirePromotionSetupEligibility(eligibility,pins),facts),'Promotion setup facts changed before publication.');
 const repository=requireOwnedLaunchSetupRepository(store),row=requireLaunchSetupCommit((await repository.read({mint,generationId:binding.generationId,generationIdentityDigest:binding.generationIdentityDigest})).receipt,repository);
 assert(row?.setupId===setupId&&row.launchPolicyHash===facts.launchPolicyHash&&same(row.native,facts.native),'Retained publication setup differs.');
 const terms=row.canonicalPolicy;assert(terms.promotion&&!terms.xUserId&&terms.developerLockSeconds===undefined&&terms.solClaimPercent===0,'Dedicated promotion publication terms required.');
 const created=await generation.verifyNativeCreation({mint,signature:row.native.signature,expectedKind:source.kind}),metadata=await store.readMetadata(mint);assert(metadata&&await metadataStatementHash(metadata)===facts.metadataStatementHash,'Original signed promotion metadata required.');
 const connection=Object.create(context.connection);connection.getAccountInfo=async address=>{const snapshot=await context.connection.getAccountInfoAndContext(address,{commitment:'finalized',minContextSlot:terminal.transactionSlot});assert(Number.isSafeInteger(snapshot?.context?.slot)&&snapshot.context.slot>=terminal.transactionSlot,'Fresh promotion community reserve required.');return snapshot.value;};
 const reservedTokens=terms.communityAllocation*10000000,reserve=await readCommunityReserveStatus({connection,programId:binding.programId,authority:binding.authority,fundingAuthority:row.creator,mint,reservedTokens,fundingSignature:row.native.signature});
 assert(reserve.verified&&reserve.status==='funded'&&reserve.fundingSignature===row.native.signature&&BigInt(reserve.fundedTokens)===BigInt(reservedTokens),'Exact finalized original promotion reserve required.');
 const router=created.proof.creator,signature=created.proof.signature,feeDistribution=buildFeeDistributionPolicy({...terms,feeRouterAddress:router},{fundedSplit:terms.protocolSplit}),record={...created.proof,creatorWallet:row.creator,launchProtection:newLaunchProtection(created.proof),
  creatorLaunchBurn:{...terms.promotion,status:'verified',receipt:structuredClone(facts.burnReceipt)},launchServiceFee:facts.feeReceipt,metadataUri:created.proof.uri,description:metadata.description,imageUri:publicMetadata(metadata).image,
  website:metadata.website,twitter:metadata.x,telegram:metadata.telegram,discord:metadata.discord,communityAllocation:terms.communityAllocation,
  communityAirdrop:fundedCommunityAirdropPolicy({allocationPercent:terms.communityAllocation,supply:1000000000,receipt:{atomic:true,signature,vault:reserve.vault,fundedTokens:Number(reserve.fundedTokens)}}),
  communityReserve:{vault:reserve.vault,tokenAccount:reserve.tokenAccount,fundingSignature:signature,fundedTokens:reserve.fundedTokens,verified:true,atomicWithPumpLaunch:true},feeDistribution,marketingAgency:terms.marketingAgency,
  solClaim:{...buildSolClaimPolicy({handle:'',percent:0,feeRouterAddress:router}),forwardingStatus:'not-selected'},
  pumpFeeRoute:{percent:100,router,scope:'per-mint-v3',verified:true,transaction:signature,programId:terms.feeRouterProgramId,initialAuthority:terms.feeRouterInitialAuthority,protocolSplit:terms.protocolSplit},
  policyStatement:row.registration.policyStatement,policySignature:row.registration.policySignature,id:'launch-'+randomUUID(),updatedAt:new Date().toISOString()};
 assert(same(canonicalLaunchPolicy(record),terms),'Published promotion differs from creator-signed canonical terms.');
 const verified=await generation.verifyRegistrationPolicy({creation:created.creation,record});assert.equal(verified.launchPolicyHash,facts.launchPolicyHash);
 await generation.assertReleaseCurrent();
 await store.update(state=>{
  requirePromotionSetupEligibility(eligibility,pins);
  if(state.launches[mint]){assert(state.launches[mint].signature===record.signature&&state.launches[mint].policyStatement===record.policyStatement&&same(state.launches[mint].creatorLaunchBurn,record.creatorLaunchBurn),'Concurrent promotion publication differs.');return;}
  registerLaunchProtection(state,record);state.launches[mint]=record;
  publications.set(record,{context,creation:created.creation,snapshot:structuredClone(record)});
  generation.bindRegisteredSource(state,{creation:created.creation,record,kind:source.kind});
  state.communityReserveReceipts||={};state.communityReserveReceipts[mint]={signature:record.signature,creatorWallet:row.creator,recordedAt:record.updatedAt};
 });
 await checkSource();
}
