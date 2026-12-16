import assert from 'node:assert/strict';
import {isDeepStrictEqual as same} from 'node:util';
import {PublicKey,VersionedMessage} from '@solana/web3.js';
import bs58 from 'bs58';
import {requirePostgresStoreIdentity} from './postgres-store.mjs';
import {requireDevnetGenerationAdmission,requireDevnetGenerationSourceIdentity,verifyDevnetGenerationNativeContext} from './devnet-generation-admission.mjs';
import {devnetGenerationDigest as hash} from './devnet-generation-policy.mjs';
import {verifyPairedClaimSignature} from './paired-claim-intent.mjs';
import {verifyV3PumpCollection} from './v3-collection-proof.mjs';
import {loadFinalizedV3Settlement} from './v3-settlement-proof.mjs';
import {v3AllocationPlan} from './v3-allocation-plan.mjs';
import {holderShareFundedByCombinedRecord} from './v3-reward-funding-records.mjs';
import {verifyV3LaunchRouterReadiness} from './v3-launch-readiness.mjs';
import {rewardAddresses} from './automatic-reward-chain.mjs';
import {v3DisbursementId} from './v3-disbursement-id.mjs';
import {verifyStandardFundingSource,fundingRecipients} from './custody-standard-funding.mjs';
import {directAllocation,directLedger,isDirectCategory} from './custody-standard-disbursement.mjs';
import {SOL_ASSET_MINT} from '../reward-merkle.js';
import {isCustodyFundingKind,custodyFundingShares} from './custody-funding-kinds.mjs';

const intents=new WeakMap(),canonical=value=>new PublicKey(value).toBase58();
function exact(value,names){assert(value&&typeof value==='object'&&!Array.isArray(value));assert(same(Object.keys(value).sort(),names.slice().sort()),'Exact native V3 funding input required.');}
function sourceTuple(state,mint,signature,kind){
 const fundingRows=bucket=>{
  const rows=state[bucket];assert(rows===undefined||rows&&typeof rows==='object'&&!Array.isArray(rows),'V3 retained funding ledger is malformed.');
  return Object.fromEntries(Object.entries(rows||{}).filter(([id,row])=>id===signature||id.startsWith(signature+':')||row?.collectionSignature===signature||Array.isArray(row?.batch?.sources)&&row.batch.sources.some(source=>source?.source===signature)));
 };
 if(isDirectCategory(kind)){
  const {ledger,id,level}=directLedger(kind,signature);
  for(const [key,row] of Object.entries(fundingRows(ledger))){
   assert(level&&key!==id&&[1,2,3].includes(row?.level)&&row.level!==level&&key===signature+':'+row.level,
    'An existing direct payout requires original recovery.');
  }
 }
 return structuredClone({launch:state.launches?.[mint],collection:state.collections?.[signature],settlement:state.v3Settlements?.[signature],
  funding:{community:fundingRows('v3CommunityFunding'),holder:fundingRows('v3HolderRewardFunding'),combined:fundingRows('v3CreatorRewardFunding')}});
}
async function nativeTransaction(connection,signature,minimum){
 const [native,statuses]=await Promise.all([connection.getTransaction(signature,{commitment:'finalized',maxSupportedTransactionVersion:1}),connection.getSignatureStatuses([signature],{searchTransactionHistory:true})]);
 const status=statuses?.value?.[0];assert(native?.meta?.err===null&&Number.isSafeInteger(native.slot)&&native.slot>=minimum&&status?.err===null&&status.confirmationStatus==='finalized'&&status.slot===native.slot&&Number.isSafeInteger(statuses.context?.slot)&&statuses.context.slot>=native.slot,'Exact finalized V3 source transaction required.');
 const message=native.transaction?.message,bytes=Buffer.from(message.serialize()),keys=message.staticAccountKeys||message.accountKeys,signatures=native.transaction.signatures;
 assert(signatures?.[0]===signature&&signatures.length===message.header.numRequiredSignatures,'Canonical V3 source signature inventory required.');
 signatures.forEach((sig,index)=>verifyPairedClaimSignature(bytes,Buffer.from(bs58.decode(sig)),new PublicKey(keys[index])));
 const meta=structuredClone({...native.meta,loadedAddresses:{writable:(native.meta.loadedAddresses?.writable||[]).map(String),readonly:(native.meta.loadedAddresses?.readonly||[]).map(String)}});
 return{slot:native.slot,blockTime:native.blockTime,transaction:{message:VersionedMessage.deserialize(bytes),signatures:[...signatures]},meta};
}
export function requireCustodyV3FundingIntent(value,{store,generation}={}){
 const saved=intents.get(value);assert(saved,'Actual native V3 funding intent required.');
 if(store)assert.equal(requirePostgresStoreIdentity(store),saved.storeIdentity,'V3 funding intent store owner differs.');
 if(generation)assert.equal(generation,saved.generation,'V3 funding intent generation differs.');
 return structuredClone(saved.descriptor);
}
export function requireCustodyV3FundingTerms(value,pins){
 requireCustodyV3FundingIntent(value,pins);return structuredClone(intents.get(value).terms);
}
export async function prepareCustodyV3FundingIntent(options){
 assert(isCustodyFundingKind(options.kind),'A fixed native V3 funding category is required.');
 return prepareNativeAllocation(options);
}
export async function prepareCustodyDirectIntent(options){
 assert(isDirectCategory(options.kind));
 return prepareNativeAllocation(options);
}
async function prepareNativeAllocation(options){
 exact(options,['store','generation','collectionSignature','kind']);
 const {store,generation,collectionSignature,kind}=options,direct=isDirectCategory(kind);
 const storeIdentity=requirePostgresStoreIdentity(store),owned=requireDevnetGenerationAdmission(generation);
 generation.assertStoreBindings({store});assert.equal(requirePostgresStoreIdentity(owned.store),storeIdentity);
 const {policy,context}=owned,connection=context.connection,g=policy.generation;
 assert(typeof collectionSignature==='string'&&bs58.decode(collectionSignature).length===64,'Canonical collection signature required.');
 await generation.assertReleaseCurrent();let state=await store.read();const mint=state.collections?.[collectionSignature]?.mint;
 assert(typeof mint==='string'&&canonical(mint)===mint,'Recorded V3 source mint required.');
 const selected=await generation.inspectSource({source:{kind:'protected-v3-launch',mint}}),source=requireDevnetGenerationSourceIdentity(selected);
 assert(source.generation===generation&&source.generationIdentityDigest===generation.publicDescriptor().generationIdentityDigest);
 const tuple=sourceTuple(state,mint,collectionSignature,kind),{launch,collection,settlement}=tuple;
 if(direct)assert(launch?.marketingAgency&&launch?.pumpFeeRoute?.protocolSplit?.agencyPercent!==undefined);
 // An X-only creator-reward record never holds the holder share, so it does not block holder funding.
 const directed=tuple.settlement?.allocationPlan?.creatorDirected;
 const retained=kind==='community'?Object.keys(tuple.funding.community):kind==='creator-reward'?Object.keys(tuple.funding.combined)
  :[...Object.keys(tuple.funding.holder),...(holderShareFundedByCombinedRecord(state,collectionSignature,directed)?Object.keys(tuple.funding.combined):[])];
 if(!direct)assert(retained.length===0,'Existing combined funding or retained V3 funding work requires exact original recovery; fresh preparation is unavailable.');
 assert(launch?.mint===mint&&launch.cluster==='devnet'&&launch.onchainVerified===true&&launch.pumpFeeRoute?.scope==='per-mint-v3'&&launch.pumpFeeRoute.programId===g.deployment.programId&&launch.pumpFeeRoute.initialAuthority===g.deployment.authority,'Actual managed V3 launch and authority required.');
 assert(collection?.signature===collectionSignature&&collection.scope==='per-mint-v3'&&collection.cluster==='devnet'&&collection.programId===g.deployment.programId&&collection.status==='collected'&&collection.onchainVerified===true&&collection.attribution==='mint-verified','Recorded native V3 collection required.');
 assert(settlement?.status==='finalized'&&settlement.mint===mint&&settlement.collectionSignature===collectionSignature&&settlement.allocationPlan?.status==='allocated-not-funded'&&(!settlement.cluster||settlement.cluster==='devnet'),'Recorded V3 allocation required.');
 const collected=await nativeTransaction(connection,collectionSignature,Math.max(g.baseline.slot,source.nativeSlot));
 const nativeCollection=await verifyV3PumpCollection({transaction:collected,signature:collectionSignature,programId:g.deployment.programId,mint,expectedLamports:collection.collectedLamports});
 assert(nativeCollection&&nativeCollection.claimId.toString('hex')===collection.claimId&&nativeCollection.router===collection.router,'Native V3 collection differs from its recorded source.');
 const settled=await nativeTransaction(connection,settlement.settlementSignature,collected.slot);
 // Fixed native verifiers receive a snapshot of the authenticated transaction.
 // Other reads remain bound to the actual generation connection.
 const proofConnection=new Proxy(connection,{get(target,name){if(name==='getTransaction')return async signature=>signature===settlement.settlementSignature?settled:target.getTransaction(signature,{commitment:'finalized',maxSupportedTransactionVersion:1});const value=Reflect.get(target,name,target);return typeof value==='function'?value.bind(target):value;}});
 const readiness=await verifyV3LaunchRouterReadiness({connection,programId:g.deployment.programId,cluster:'devnet',expectedProgramDataSha256:g.deployment.programDataSha256,mint,creatorWallet:launch.creatorWallet,initialAuthority:g.deployment.authority,split:launch.pumpFeeRoute.protocolSplit,directedShares:launch.feeDistribution?.creatorDirected?.shares,requireProtectedPolicy:true,agencySelection:launch.marketingAgency});
 assert(readiness.ready&&readiness.protectedPolicy===true&&readiness.configuredRouter===collection.router,'Native protected V3 funding policy required.');
 const proof=await loadFinalizedV3Settlement({connection:proofConnection,signature:settlement.settlementSignature,programId:g.deployment.programId,mint,cluster:'devnet',authority:g.deployment.authority,creator:launch.creatorWallet,claimId:nativeCollection.claimId,expectedLamports:nativeCollection.expectedLamports,split:launch.pumpFeeRoute.protocolSplit,includePosition:true});
 assert(proof&&proof.signature===settlement.settlementSignature&&proof.slot===settled.slot&&proof.claimId===collection.claimId&&proof.position&&proof.authorization!=='restricted-devnet-qa-recovery','Native V3 settlement allocation unavailable.');
 const plan=v3AllocationPlan({launch,cluster:'devnet',settlement:{...proof,position:settlement.allocationPlan.allocationVersion===2?proof.position:undefined,programId:g.deployment.programId,collectionSignature,settlementSignature:settlement.settlementSignature}});
 assert(same(plan,settlement.allocationPlan),'Recorded V3 allocation differs from native evidence.');
 if(kind==='holder-reward')assert(!holderShareFundedByCombinedRecord(state,collectionSignature,plan.creatorDirected),'Holder allocation already belongs to combined funding.');
 const shares=direct?null:custodyFundingShares(kind,plan);assert(direct||/^[1-9]\d*$/.test(shares.amount),'Positive native V3 funding allocation required.');
 const recipient=String(rewardAddresses({programId:g.deployment.programId,authority:g.deployment.authority,mint}).vault),withdrawalId=v3DisbursementId(kind,settlement.settlementSignature).toString('hex');
 const allocation=direct?directAllocation({launch,settlement,plan,kind,authority:g.deployment.authority,recipients:fundingRecipients(settlement,context.env)}):
  {kind,asset:SOL_ASSET_MINT,decimals:9,...shares,recipient,withdrawalId};
 const native=await verifyDevnetGenerationNativeContext({policy,connection,minContextSlot:settled.slot});
 const programData=await connection.getAccountInfo(new PublicKey(native.programDataAddress),'finalized');assert(programData&&Buffer.from(programData.data).readBigUInt64LE(4)<BigInt(settled.slot),'Settlement predates the reviewed native executable.');
 await generation.assertReleaseCurrent();const current=await generation.inspectSource({source:{kind:'protected-v3-launch',mint}}),currentScope=requireDevnetGenerationSourceIdentity(current);
 assert(currentScope.generation===generation&&currentScope.sourceHash===source.sourceHash,'Native V3 source changed during preparation.');
 state=await store.read();assert(same(tuple,sourceTuple(state,mint,collectionSignature,kind)),'Stored V3 funding source changed during preparation.');
 generation.assertStoreBindings({store});requirePostgresStoreIdentity(store);
 const position=Object.fromEntries(['settledBeforeLamports','settledAfterLamports','creatorPoolBeforeLamports','creatorPoolAfterLamports'].map(name=>[name,proof.position[name]]));
 const descriptor={version:1,generationId:g.generationId,generationIdentityDigest:source.generationIdentityDigest,genesisHash:g.genesisHash,programId:g.deployment.programId,programDataSha256:g.deployment.programDataSha256,authority:g.deployment.authority,mint,sourceHash:source.sourceHash,
  collection:{signature:collectionSignature,slot:collected.slot,claimId:collection.claimId,amount:String(nativeCollection.expectedLamports)},settlement:{signature:settlement.settlementSignature,slot:settled.slot,claim:proof.claim,allocationHash:hash(plan),position},allocation,financialAdmission:false};
 descriptor.intentId='v3-funding:'+hash(descriptor);descriptor.intentHash=hash(descriptor);
 let terms={creator:launch.creatorWallet,split:launch.pumpFeeRoute.protocolSplit};
 if(terms.split.agencyPercent!==undefined){
  const standard=await verifyStandardFundingSource({store,context,g,binding:source,sourceHash:source.sourceHash,tuple,kind});
  const {standard:reviewed,intentId,intentHash,...projection}=standard.descriptor;
  const {intentId:legacyId,intentHash:legacyHash,...expected}=descriptor;
  assert(same(projection,expected),'Reviewed Standard allocation differs from the native proof.');
  Object.assign(descriptor,{standard:reviewed,intentId,intentHash});terms=standard.terms;
  await generation.assertReleaseCurrent();
  assert(same(tuple,sourceTuple(await store.read(),mint,collectionSignature,kind)));
 }
 const capability=Object.freeze({});intents.set(capability,{storeIdentity,generation,descriptor:structuredClone(descriptor),terms:structuredClone(terms)});return{intent:capability,descriptor:structuredClone(descriptor)};
}
