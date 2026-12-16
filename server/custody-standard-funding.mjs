// Standard launch terms used by the app reviewer and the private native producer.
// Neither a projection nor a serialized descriptor is a source admission.
import assert from 'node:assert/strict';
import {isDeepStrictEqual as same} from 'node:util';
import {PublicKey,Transaction} from '@solana/web3.js';
import {deriveAgencyPolicyV3,decodeAgencyPolicyV3} from '../agency-mint-router-v3.js';
import {buildInitializeMintAutomationV3,verifyMintAutomationV3} from '../mint-automation-v3.js';
import {canonicalLaunchPolicy} from '../launch-policy-auth.js';
import {SOL_ASSET_MINT} from '../reward-merkle.js';
import {rewardAddresses} from './automatic-reward-chain.mjs';
import {v3DisbursementId} from './v3-disbursement-id.mjs';
import {v3AllocationPlan} from './v3-allocation-plan.mjs';
import {devnetGenerationDigest as hash} from './devnet-generation-policy.mjs';
import {requireOwnedCustodyReservationRepository,requireOwnedWalletReferralIdentityRepository} from './postgres-store.mjs';
import {readCustodyLaunchServicePolicy} from './custody-launch-service-quote.mjs';
import {verifyStandardAgencyMint,verifyStandardAgencyTerms} from './custody-launch-agency.mjs';
import {isDirectCategory,requireDirectFlags,directAllocation} from './custody-standard-disbursement.mjs';

export const isManagedFunding=kind=>['v3-mint-automation','v3-reward-funding-sol'].includes(kind);
export function requireFundingFlags(env,category){
  assert(['community','holder-reward'].includes(category)&&env.FUNDED_V3_AUTO_DISBURSEMENT_ENABLED==='true'
    &&env[category==='community'?'FUNDED_V3_COMMUNITY_FUNDING_ENABLED':'FUNDED_V3_CREATOR_REWARD_FUNDING_ENABLED']==='true',
  'Automatic funding and this reward category must be explicitly enabled.');
}
export function fundingRecipients(settlement,env){
  const operations=env.FUNDED_V3_OPERATIONS_RECIPIENT,missing=String(PublicKey.default);
  assert(typeof operations==='string'&&String(new PublicKey(operations))===operations&&operations!==missing,'Pinned operations recipient required.');
  const refs=settlement.referralUpline;
  assert(Array.isArray(refs)&&refs.length<=3&&refs.every(key=>typeof key==='string'&&key!==missing&&String(new PublicKey(key))===key)
    &&new Set(refs).size===refs.length&&/^[a-f0-9]{64}$/.test(settlement.referralSnapshotHash));
  return[operations,...[0,1,2].map(n=>refs[n]||missing)];
}

export function projectedStandardFunding({g,binding,env,sourceHash,launch,collection,settlement,kind}){
  const mint=launch.mint,{authority,programId,programDataSha256}=g.deployment,signature=collection.signature;
  const plan=v3AllocationPlan({launch,settlement});
  const direct=isDirectCategory(kind);
  assert((direct||['community','holder-reward'].includes(kind))&&same(plan,settlement.allocationPlan)&&plan.agency?.status==='allocated-not-executed'
    &&settlement.categoryLamports.length===8&&settlement.status==='finalized'&&settlement.collectionSignature===signature
    &&settlement.authorization==='authority-fixed-policy'&&settlement.allocationModel==='carry'&&settlement.programId===programId
    &&collection.status==='collected'&&collection.mint===mint&&collection.programId===programId&&collection.claimId===settlement.claimId);
  const amount=kind==='community'?plan.protocol.communityLamports:plan.creatorDirected.holderLamports;
  assert((direct||/^[1-9]\d*$/.test(amount))&&String(collection.collectedLamports)===plan.grossLamports);
  const recipient=String(rewardAddresses({programId,authority,mint}).vault),withdrawalId=v3DisbursementId(kind,settlement.settlementSignature).toString('hex');
  const recipients=fundingRecipients(settlement,env);
  const allocation=direct?directAllocation({launch,settlement,plan,recipients,kind,authority}):
    {kind,asset:SOL_ASSET_MINT,decimals:9,category:kind==='community'?5:0,beneficiary:kind==='community'?7:1,
      amount,holderAmount:kind==='community'?'0':amount,recipient,withdrawalId};
  const descriptor={version:1,generationId:g.generationId,generationIdentityDigest:binding.generationIdentityDigest,
    genesisHash:g.genesisHash,programId,programDataSha256,authority,mint,sourceHash,
    collection:{signature,slot:collection.slot,claimId:collection.claimId,amount:plan.grossLamports},
    settlement:{signature:settlement.settlementSignature,slot:settlement.slot,claim:settlement.claim,allocationHash:hash(plan),position:settlement.position},
    allocation,financialAdmission:false,standard:{agencyRevision:launch.marketingAgency.configRevision,
      referralSnapshotHash:settlement.referralSnapshotHash,recipientsHash:hash(recipients),settlementReservationId:settlement.custodyReservationId}};
  descriptor.intentId=(direct?'v3-direct:':'v3-funding:')+hash(descriptor);descriptor.intentHash=hash(descriptor);
  return{descriptor,terms:{creator:launch.creatorWallet,split:launch.pumpFeeRoute.protocolSplit,recipients}};
}

// A writeable public row cannot establish recipients. Rejoin both private
// originals and the first qualifying identity proof before a new grant.
export async function verifyStandardFundingSource({store,context,g,binding,sourceHash,tuple,kind}){
  const {launch,collection,settlement}=tuple,{env}=context;
  if(isDirectCategory(kind))requireDirectFlags(env,kind);else requireFundingFlags(env,kind);
  assert(context.custodyBootstrap&&env.FUNDED_V3_AGENCY_ENABLED==='true');
  const standardAgency=readCustodyLaunchServicePolicy(context).standardAgency;
  const policy=canonicalLaunchPolicy(launch);
  verifyStandardAgencyTerms(policy,standardAgency);
  const projected=projectedStandardFunding({g,binding,env,sourceHash,...tuple,kind});
  const repository=requireOwnedCustodyReservationRepository(store),identity=requireOwnedWalletReferralIdentityRepository(store);
  const read=reservationId=>repository.read({genesisHash:g.genesisHash,authority:g.deployment.authority,reservationId});
  const [collected,settled]=await Promise.all([read(collection.custodyReservationId),read(settlement.custodyReservationId)]);
  const ce=collected?.terminal?.nativeEvidence,se=settled?.terminal?.nativeEvidence;
  assert(collected?.terminal?.outcome==='succeeded'&&collected.original.signature===collection.signature&&ce?.kind==='exact-pump-curve-sol-collection-v1'
    &&same(ce.collection,collection)&&ce.source.sourceHash===sourceHash&&ce.source.generationIdentityDigest===binding.generationIdentityDigest);
  assert(settled?.terminal?.outcome==='succeeded'&&settled.original.signature===settlement.settlementSignature
    &&se?.kind==='exact-v3-settlement-sol-v1'&&se.source.sourceHash===sourceHash&&se.source.generationIdentityDigest===binding.generationIdentityDigest
    &&se.source.collectionHash===hash(collection)&&same(se.source.standardAgency,standardAgency)&&same(se.allocationPlan,settlement.allocationPlan)
    &&same(se.source.marketingAgency,launch.marketingAgency)&&same(se.source.terms.feeDistribution,launch.feeDistribution));
  for(const [name,value] of Object.entries(se.proof))assert(same(settlement[name],value),'Published Standard settlement differs from its exact native proof.');
  const first=Object.values((await store.read()).v3Settlements||{}).filter(r=>r?.mint===launch.mint&&r.position?.settledBeforeLamports==='0');
  assert.equal(first.length,1);
  const initial=first[0].custodyReservationId===settlement.custodyReservationId?settled:await read(first[0].custodyReservationId);
  const prior=initial?.terminal?.nativeEvidence;
  assert(initial?.terminal?.outcome==='succeeded'&&prior?.kind==='exact-v3-settlement-sol-v1'&&prior.source.sourceHash===sourceHash
    &&prior.proof.position.settledBeforeLamports==='0'&&prior.proof.mint===launch.mint&&prior.proof.slot<=settlement.slot
    &&prior.proof.blockTime*1000===settlement.referralQualifiedAtMs);
  const proof=await identity.readUpline({binding:{generationId:g.generationId,generationIdentityDigest:binding.generationIdentityDigest},
    wallet:launch.creatorWallet,qualifiedAtMs:settlement.referralQualifiedAtMs});
  const facts=identity.inspectUpline(proof);
  assert(facts.snapshotHash===settlement.referralSnapshotHash&&facts.status===settlement.referralUplineStatus
    &&same(facts.upline,settlement.referralUpline)&&first[0].referralSnapshotHash===facts.snapshotHash);
  return{descriptor:projected.descriptor,terms:{...projected.terms,policy,standardAgency}};
}

export function automationInput(d,terms){
  assert(d.standard&&hash(terms.recipients)===d.standard.recipientsHash);
  return{programId:d.programId,mint:d.mint,authority:d.authority,creator:terms.creator,
    policy:deriveAgencyPolicyV3(d.programId,d.mint).address,recipients:terms.recipients};
}
export function buildManagedAutomation(d,terms,blockhash){
  const built=buildInitializeMintAutomationV3(automationInput(d,terms));
  const transaction=new Transaction({feePayer:new PublicKey(d.authority),recentBlockhash:blockhash}).add(built.instruction);
  const intentHash=hash({domain:'funded.standard.mint-automation.v1',allocation:d.intentHash,recipients:terms.recipients});
  return{...built,transaction,intentHash,intentId:'reward:automation:'+intentHash};
}
export function verifyStandardAutomation(account,d,terms){
  assert(account?.executable===false&&verifyMintAutomationV3(account,automationInput(d,terms)),'Immutable automation recipients differ.');
}
export function verifyStandardFundingPolicy(account,d,terms){
  const pin=terms.standardAgency;
  assert(d.standard&&account?.executable===false&&terms.policy.mint===d.mint&&terms.policy.creatorWallet===terms.creator
    &&terms.policy.feeRouterProgramId===d.programId&&terms.policy.feeRouterInitialAuthority===d.authority
    &&same(terms.policy.protocolSplit,terms.split)&&pin.revision===d.standard.agencyRevision);
  verifyStandardAgencyMint(account,terms.policy,pin);
  const p=decodeAgencyPolicyV3(account,{programId:d.programId,mint:d.mint,creator:terms.creator,initialAuthority:d.authority,
    shares:terms.policy,protocolUnits:pin.protocolUnits,selectedAgents:pin.selectedAgents});
  assert(p.allocationModel==='carry'&&p.settledLamports>=BigInt(d.settlement.position.settledAfterLamports));
  return p;
}
