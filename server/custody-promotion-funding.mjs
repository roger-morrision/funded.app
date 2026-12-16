// Dedicated captured paid-promotion funding facts. Public projections and packet
// builders grant no source, reservation, key, signature or transport authority.
import assert from 'node:assert/strict';
import {isDeepStrictEqual as same} from 'node:util';
import {PublicKey,Transaction} from '@solana/web3.js';
import nacl from 'tweetnacl';
import bs58 from 'bs58';
import {deriveAgencyPolicyV3,decodeAgencyPolicyV3,agencyProtocolUnits,agencyProtocolSplit} from '../agency-mint-router-v3.js';
import {buildInitializeMintAutomationV3,verifyMintAutomationV3} from '../mint-automation-v3.js';
import {canonicalLaunchPolicy,launchPolicyStatement} from '../launch-policy-auth.js';
import {MARKETING_AGENCY_POLICY,newLaunchAgencySelection} from '../config/marketing-agency.js';
import {validateAgencyRules} from '../config/agency-rules.js';
import {SOL_ASSET_MINT} from '../reward-merkle.js';
import {SOLANA_GENESIS} from '../solana-network.js';
import {rewardAddresses} from './automatic-reward-chain.mjs';
import {v3DisbursementId} from './v3-disbursement-id.mjs';
import {v3AllocationPlan} from './v3-allocation-plan.mjs';
import {devnetGenerationDigest as hash} from './devnet-generation-policy.mjs';
import {launchServiceExact as exact} from './custody-launch-service-quote.mjs';
import {fundingRecipients,requireFundingFlags} from './custody-standard-funding.mjs';
import {isDirectCategory,directAllocation,requireDirectFlags} from './custody-standard-disbursement.mjs';
import {requirePromotionSourceEligibility} from './custody-launch-promotion-source.mjs';
import {requirePostgresStoreIdentity,requireOwnedCustodyReservationRepository,requireOwnedWalletReferralIdentityRepository} from './postgres-store.mjs';

const own=(value,name)=>Object.hasOwn(value,name),hex=value=>typeof value==='string'&&/^[a-f0-9]{64}$/.test(value);
const key=value=>{assert(typeof value==='string'&&String(new PublicKey(value))===value&&value!==String(PublicKey.default),'Canonical captured promotion key required.');return value;};
function pick(value,keys){
 assert(value&&[Object.prototype,null].includes(Object.getPrototypeOf(value)),'Own captured promotion fields required.');const d=Object.getOwnPropertyDescriptors(value);
 return Object.fromEntries(keys.map(k=>{assert(d[k]?.enumerable&&own(d[k],'value'),'Captured promotion field accessors refused.');return[k,d[k].value];}));
}
function data(value){
 let nodes=0;const seen=new Set(),visit=(v,depth=0)=>{
  assert(++nodes<=8192&&depth<20,'Bounded captured promotion data required.');if(v===null||typeof v==='boolean')return v;
  if(typeof v==='string'){assert(v.length<=32768);return v;}if(typeof v==='number'){assert(Number.isFinite(v));return v;}
  const array=Array.isArray(v);assert(v&&typeof v==='object'&&Object.getPrototypeOf(v)===(array?Array.prototype:Object.prototype)&&!seen.has(v),'Plain acyclic captured promotion data required.');seen.add(v);
  const d=Object.getOwnPropertyDescriptors(v),names=Reflect.ownKeys(d);assert(names.length<=256);
  const field=k=>{assert(d[k]?.enumerable&&own(d[k],'value'),'Captured promotion accessors refused.');return visit(d[k].value,depth+1);};
  const out=array?(assert(names.length===d.length.value+1),Array.from({length:d.length.value},(_,n)=>field(n))):Object.fromEntries(names.map(k=>{assert(typeof k==='string');return[k,field(k)];}));seen.delete(v);return Object.freeze(out);
 };const result=visit(value);assert(Buffer.byteLength(JSON.stringify(result))<=65536,'Captured promotion byte bound exceeded.');return result;
}
function capturedAgency(value){
 const pin=exact(value,['revision','promotionRecipient','protocolUnits','rules','selectedAgents']);
 assert(typeof pin.revision==='string'&&/^[1-9]\d{0,19}$/.test(pin.revision)&&BigInt(pin.revision)<=0xffffffffffffffffn,'Captured promotion agency revision required.');key(pin.promotionRecipient);
 assert(same(pin.protocolUnits,agencyProtocolUnits())&&same(pin.selectedAgents,newLaunchAgencySelection({promotion:true}))&&same(pin.rules,validateAgencyRules(pin.rules)),'Exact captured three-agent promotion policy required.');return pin;
}
function captured(launch,g,binding){
 const p=exact(launch.creatorLaunchBurn.receipt.policyConsent,['version','kind','binding','walletPreparationId','consentId','reviewHash','launchPolicyHash','messageHash','wireHash','signature','policyStatement','policySignature','createdAt','reviewExpiresAt']),terms=canonicalLaunchPolicy(launch);
 const expected={generationId:g.generationId,generationIdentityDigest:binding.generationIdentityDigest,genesisHash:g.genesisHash,...exact(g.deployment,['programId','programDataSha256','authority'])};
 assert(p.version===1&&p.kind==='paid-promotion-launch-policy-consent'&&same(p.binding,expected)&&g.cluster==='devnet'&&g.genesisHash===SOLANA_GENESIS.devnet&&hex(binding.generationIdentityDigest)&&hex(g.deployment.programDataSha256),'Captured paid consent generation binding differs.');key(g.deployment.programId);key(g.deployment.authority);
 for(const name of ['walletPreparationId','consentId','reviewHash','launchPolicyHash','messageHash','wireHash'])assert(hex(p[name]),'Exact captured promotion consent digest required.');
 assert(p.consentId===hash({kind:'promotion-v3-launch-consent',walletPreparationId:p.walletPreparationId})&&p.launchPolicyHash===hash(terms)
  &&p.signature===launch.signature&&p.signature===terms.transaction&&p.policyStatement===launchPolicyStatement(launch)&&launch.policyStatement===p.policyStatement&&launch.policySignature===p.policySignature,'Original captured promotion policy differs.');
 const signature=bs58.decode(p.policySignature);assert(signature.length===64&&bs58.encode(signature)===p.policySignature&&nacl.sign.detached.verify(new TextEncoder().encode(p.policyStatement),signature,new PublicKey(terms.creatorWallet).toBytes()),'Original captured creator consent signature differs.');
 const created=Date.parse(p.createdAt);assert(Number.isSafeInteger(created)&&created>0&&new Date(created).toISOString()===p.createdAt&&Number.isSafeInteger(p.reviewExpiresAt)&&p.reviewExpiresAt>created,'Historical captured consent window differs.');
 assert(terms.promotion&&['pro','premier'].includes(terms.promotion.tier)&&!terms.promotion.burnSignature&&terms.solClaimPercent===0&&!terms.xUserId&&terms.developerLockSeconds===undefined,'Dedicated captured paid promotion terms required.');
 const receipt=launch.creatorLaunchBurn.receipt,pin=capturedAgency(receipt.promotionPolicy.promotionAgency);
 assert(same(terms.protocolSplit,agencyProtocolSplit(pin.protocolUnits))&&same(terms.marketingAgency,{version:MARKETING_AGENCY_POLICY.version,configRevision:pin.revision,selectedAgents:pin.selectedAgents}),'Captured promotion agency terms differ.');
 return{policy:terms,promotionAgency:pin,promotion:{promotionReceiptHash:hash(receipt),agencyRevision:pin.revision,consentId:p.consentId,reviewHash:p.reviewHash,launchPolicyHash:p.launchPolicyHash,walletPreparationId:p.walletPreparationId}};
}
export function projectedPromotionFunding(options){
 const input=exact(options,['g','binding','env','sourceHash','launch','collection','settlement','kind']);
 // The owner binding may contain an unexported generation handle. Copy only the
 // needed digest; never inspect unrelated effective credential/price entries.
 const digest=Object.getOwnPropertyDescriptor(input.binding,'generationIdentityDigest'),recipientField=Object.getOwnPropertyDescriptor(input.env,'FUNDED_V3_OPERATIONS_RECIPIENT');
 assert(digest?.enumerable&&own(digest,'value')&&recipientField?.enumerable&&own(recipientField,'value'),'Own captured funding binding/recipient required.');
 const generation=pick(input.g,['generationId','cluster','genesisHash','deployment']);generation.deployment=pick(generation.deployment,['programId','programDataSha256','authority']);
 const {g,sourceHash,launch,collection,settlement,kind,binding,env}=data({...input,g:generation,binding:{generationIdentityDigest:digest.value},env:{FUNDED_V3_OPERATIONS_RECIPIENT:recipientField.value}});
 assert(hex(sourceHash),'Captured promotion source digest required.');const paid=captured(launch,g,binding),mint=launch.mint,{programId,programDataSha256,authority}=g.deployment,signature=collection.signature;
 const plan=v3AllocationPlan({launch,settlement}),direct=isDirectCategory(kind);
 assert((direct||['community','holder-reward'].includes(kind))&&same(plan,settlement.allocationPlan)&&plan.agency?.status==='allocated-not-executed'&&settlement.categoryLamports.length===8
  &&settlement.status==='finalized'&&settlement.collectionSignature===signature&&settlement.authorization==='authority-fixed-policy'&&settlement.allocationModel==='carry'&&settlement.programId===programId
  &&collection.status==='collected'&&collection.mint===mint&&collection.programId===programId&&collection.claimId===settlement.claimId&&String(collection.collectedLamports)===plan.grossLamports,'Captured paid funding allocation differs.');
 const amount=kind==='community'?plan.protocol.communityLamports:plan.creatorDirected.holderLamports;assert(direct||/^[1-9]\d*$/.test(amount));
 const recipients=fundingRecipients(settlement,env),recipient=String(rewardAddresses({programId,authority,mint}).vault),withdrawalId=v3DisbursementId(kind,settlement.settlementSignature).toString('hex');
 const allocation=direct?directAllocation({launch,settlement,plan,recipients,kind,authority}):{kind,asset:SOL_ASSET_MINT,decimals:9,category:kind==='community'?5:0,beneficiary:kind==='community'?7:1,amount,holderAmount:kind==='community'?'0':amount,recipient,withdrawalId};
 const descriptor={version:1,generationId:g.generationId,generationIdentityDigest:binding.generationIdentityDigest,genesisHash:g.genesisHash,programId,programDataSha256,authority,mint,sourceHash,
  collection:{signature,slot:collection.slot,claimId:collection.claimId,amount:plan.grossLamports},settlement:{signature:settlement.settlementSignature,slot:settlement.slot,claim:settlement.claim,allocationHash:hash(plan),position:settlement.position},
  allocation,financialAdmission:false,promotion:{...paid.promotion,referralSnapshotHash:settlement.referralSnapshotHash,recipientsHash:hash(recipients),settlementReservationId:settlement.custodyReservationId}};
 const domain='funded.promotion.allocation.v1';descriptor.intentId=(direct?'v3-direct:':'v3-funding:')+hash({domain,descriptor});descriptor.intentHash=hash({domain,descriptor});
 return{descriptor,terms:{creator:launch.creatorWallet,split:launch.pumpFeeRoute.protocolSplit,recipients,policy:paid.policy,promotionAgency:paid.promotionAgency}};
}

// This private join accepts only an actual owner-bound source capability and
// retained SQL originals. Neither its pure projection nor public paid labels
// establish the source, first qualifying referral cutoff, or transport rights.
export async function verifyPromotionFundingSource(options){
 const input=exact(options,['store','context','generation','g','binding','sourceHash','tuple','kind','sourceEligibility']);
 const tuple=data(exact(input.tuple,['launch','collection','settlement'])),{launch,collection,settlement}=tuple;
 const {store,context,generation,sourceHash,kind,sourceEligibility}=input,pins={context,generation,mint:launch.mint,sourceHash};
 const source=requirePromotionSourceEligibility(sourceEligibility,pins);
 assert(context.store===store&&context.policy.generation===input.g&&context.custodyBootstrap&&!context.priceBootstrap&&!context.residentBootstrap,'Actual primary promotion funding owner required.');
 const generationFields=pick(input.g,['generationId','cluster','genesisHash','deployment']);generationFields.deployment=pick(generationFields.deployment,['programId','programDataSha256','authority']);
 const g=data(generationFields),binding=data(pick(input.binding,['generationIdentityDigest'])),env={};
 for(const name of ['FUNDED_V3_OPERATIONS_RECIPIENT','FUNDED_V3_AUTO_DISBURSEMENT_ENABLED','FUNDED_V3_COMMUNITY_FUNDING_ENABLED','FUNDED_V3_CREATOR_REWARD_FUNDING_ENABLED','FUNDED_V3_OPERATIONS_PAYOUT_ENABLED','FUNDED_V3_CREATOR_WALLET_PAYOUT_ENABLED','FUNDED_V3_REFERRAL_PAYOUT_ENABLED','FUNDED_V3_AGENCY_ENABLED']){
  const d=Object.getOwnPropertyDescriptor(context.env,name);if(d){assert(d.enumerable&&own(d,'value'),'Own funding flag/recipient required.');env[name]=d.value;}
 }
 const capturedEnv=data(env);if(isDirectCategory(kind))requireDirectFlags(capturedEnv,kind);else requireFundingFlags(capturedEnv,kind);
 assert(capturedEnv.FUNDED_V3_AGENCY_ENABLED==='true','Explicit paid agency funding selection required.');
 const projected=projectedPromotionFunding({g,binding,env:capturedEnv,sourceHash,...tuple,kind}),d=projected.descriptor,terms=projected.terms;
 const promotion=Object.fromEntries(['promotionReceiptHash','agencyRevision','consentId','reviewHash','launchPolicyHash','walletPreparationId'].map(k=>[k,d.promotion[k]]));
 assert(same(source.descriptor,{version:1,generationId:g.generationId,generationIdentityDigest:binding.generationIdentityDigest,genesisHash:g.genesisHash,...g.deployment,mint:launch.mint,sourceHash,promotion,financialAdmission:false})
  &&same(source.terms,{creator:terms.creator,split:terms.split,policy:terms.policy,promotionAgency:terms.promotionAgency})&&source.financialAdmission===false,'Actual paid source differs from captured funding.');
 const identity=requirePostgresStoreIdentity(store),repository=requireOwnedCustodyReservationRepository(store),referrals=requireOwnedWalletReferralIdentityRepository(store),ownerEnv=context.env,ownerPolicy=context.policy;
 const check=()=>{
  assert(same(requirePromotionSourceEligibility(sourceEligibility,pins),source),'Paid source capability changed.');
  assert(context.store===store&&context.env===ownerEnv&&context.policy===ownerPolicy&&context.policy.generation===input.g&&same(pick(input.g,['generationId','cluster','genesisHash']),pick(g,['generationId','cluster','genesisHash']))&&same(pick(input.g.deployment,['programId','programDataSha256','authority']),g.deployment),'Paid funding owner/generation changed.');
  assert(requirePostgresStoreIdentity(store)===identity&&requireOwnedCustodyReservationRepository(store)===repository&&requireOwnedWalletReferralIdentityRepository(store)===referrals,'Paid funding repositories changed.');
  for(const name of Object.keys(capturedEnv)){const field=Object.getOwnPropertyDescriptor(ownerEnv,name);assert(field?.enumerable&&own(field,'value')&&field.value===capturedEnv[name],'Paid funding selection/recipient changed.');}
 };
 const after=async work=>{check();const value=await work();check();return value;};
 const read=id=>{assert(hex(id),'Exact private promotion reservation required.');return after(()=>repository.read({genesisHash:g.genesisHash,authority:g.deployment.authority,reservationId:id}));};
 const original=(row,reservationId,signature,kind)=>{
  assert(row?.reservationId===reservationId&&row.terminal?.outcome==='succeeded'&&row.original?.signature===signature&&row.terminal.nativeEvidence?.kind===kind,'Retained successful promotion original required.');
  const r=row.request;assert(r?.generationId===g.generationId&&r.generationIdentityDigest===binding.generationIdentityDigest&&r.genesisHash===g.genesisHash&&r.authority===g.deployment.authority&&same(r.sources,[{kind:'protected-v3-launch',mint:launch.mint,sourceHash}]),'Private original generation/source differs.');
  const evidence=row.terminal.nativeEvidence,s=evidence.source;
  assert(s?.sourceHash===sourceHash&&s.generationIdentityDigest===binding.generationIdentityDigest&&same(s.promotion,promotion)&&same(s.promotionAgency,terms.promotionAgency)&&!own(s,'standardAgency')&&!own(s,'standard'),'Private original captured paid terms differ.');return evidence;
 };
 const collected=await read(collection.custodyReservationId),settled=await read(settlement.custodyReservationId);
 const ce=original(collected,collection.custodyReservationId,collection.signature,'exact-pump-curve-sol-collection-v1');assert(same(ce.collection,collection),'Published paid collection differs from original.');
 const settlementEvidence=(row,record)=>{
  const evidence=original(row,record.custodyReservationId,record.settlementSignature,'exact-v3-settlement-sol-v1'),s=evidence.source;
  assert(same(s.marketingAgency,launch.marketingAgency)&&same(s.terms?.feeDistribution,launch.feeDistribution)&&same(evidence.allocationPlan,record.allocationPlan),'Private paid settlement policy/allocation differs.');
  const required=['cluster','genesisHash','signature','slot','blockTime','mint','router','claim','policy','claimId','expectedLamports','categoryLamports','allocationModel','authorization','position'];
  assert(evidence.proof&&required.every(k=>own(evidence.proof,k))&&evidence.proof.cluster==='devnet'&&evidence.proof.genesisHash===g.genesisHash&&evidence.proof.signature===record.settlementSignature,'Complete exact native paid settlement proof required.');
  for(const [name,value] of Object.entries(evidence.proof))assert(same(record[name],value),'Published paid settlement differs from native proof.');return evidence;
 };
 const se=settlementEvidence(settled,settlement);assert(se.source.collectionHash===hash(collection),'Paid settlement collection lineage differs.');
 // Project only this launch, current settlement and first-settlement candidates.
 // Unrelated public tables or later rounds neither enter the byte bound nor
 // invalidate an otherwise unchanged retained lineage.
 const projection=raw=>{
  const tables=pick(raw,['launches','v3Settlements']),published=Object.getOwnPropertyDescriptor(tables.launches,launch.mint);
  assert(published?.enumerable&&own(published,'value'),'Published paid launch required.');const first=[],current=[];
  for(const field of Object.values(Object.getOwnPropertyDescriptors(tables.v3Settlements))){
   assert(field.enumerable&&own(field,'value'),'Own settlement projection required.');const r=field.value;if(!r)continue;
   const mint=Object.getOwnPropertyDescriptor(r,'mint');assert(mint?.enumerable&&own(mint,'value'),'Own settlement mint required.');if(mint.value!==launch.mint)continue;
   const fields=pick(r,['position','custodyReservationId']),position=pick(fields.position,['settledBeforeLamports']);
   if(position.settledBeforeLamports==='0')first.push(r);if(fields.custodyReservationId===settlement.custodyReservationId)current.push(r);
  }
  assert(first.length===1&&current.length===1&&same(current[0],settlement),'One retained first and exact current paid settlement required.');return data({launch:published.value,first:first[0],current:current[0]});
 };
 const view=projection(await after(()=>store.read())),initialRecord=view.first;
 const initial=initialRecord.custodyReservationId===settlement.custodyReservationId?settled:await read(initialRecord.custodyReservationId),prior=settlementEvidence(initial,initialRecord);
 assert(prior.proof.position?.settledBeforeLamports==='0'&&prior.proof.mint===launch.mint&&Number.isSafeInteger(prior.proof.slot)&&prior.proof.slot<=settlement.slot
  &&Number.isSafeInteger(prior.proof.blockTime)&&prior.proof.blockTime*1000===settlement.referralQualifiedAtMs,'Exact first private paid settlement referral cutoff differs.');
 const proof=await after(()=>referrals.readUpline({binding:{generationId:g.generationId,generationIdentityDigest:binding.generationIdentityDigest},wallet:launch.creatorWallet,qualifiedAtMs:settlement.referralQualifiedAtMs}));
 const facts=referrals.inspectUpline(proof);check();assert(facts.snapshotHash===settlement.referralSnapshotHash&&facts.status===settlement.referralUplineStatus&&same(facts.upline,settlement.referralUpline)&&initialRecord.referralSnapshotHash===facts.snapshotHash,'Original private paid referral snapshot differs.');
 const latest=projection(await after(()=>store.read()));
 assert(same(view.launch,launch)&&same(latest,view),'Paid funding source/settlements changed during private join.');check();return projected;
}
export function promotionAutomationInput(d,terms){
 assert(d.promotion&&!own(d,'standard')&&terms.promotionAgency&&!own(terms,'standardAgency')&&hash(terms.recipients)===d.promotion.recipientsHash,'Exact distinct captured promotion funding required.');
 return{programId:d.programId,mint:d.mint,authority:d.authority,creator:terms.creator,policy:deriveAgencyPolicyV3(d.programId,d.mint).address,recipients:terms.recipients};
}
export function buildPromotionAutomation(d,terms,blockhash){
 const built=buildInitializeMintAutomationV3(promotionAutomationInput(d,terms)),transaction=new Transaction({feePayer:new PublicKey(d.authority),recentBlockhash:blockhash}).add(built.instruction);
 const intentHash=hash({domain:'funded.promotion.mint-automation.v1',allocation:d.intentHash,recipients:terms.recipients});return{...built,transaction,intentHash,intentId:'reward:automation:'+intentHash};
}
export function verifyPromotionAutomation(account,d,terms){assert(account?.executable===false&&verifyMintAutomationV3(account,promotionAutomationInput(d,terms)),'Immutable promotion automation recipients differ.');}
export function verifyPromotionFundingPolicy(account,d,terms){
 promotionAutomationInput(d,terms);const pin=capturedAgency(terms.promotionAgency),p=terms.policy;
 assert(account?.executable===false&&account.data.length===663&&p.mint===d.mint&&p.creatorWallet===terms.creator&&p.feeRouterProgramId===d.programId&&p.feeRouterInitialAuthority===d.authority
  &&same(p.protocolSplit,terms.split)&&hash(p)===d.promotion.launchPolicyHash&&pin.revision===d.promotion.agencyRevision,'Captured promotion native funding policy differs.');
 const policy=decodeAgencyPolicyV3(account,{programId:d.programId,mint:d.mint,creator:terms.creator,initialAuthority:d.authority,shares:p,protocolUnits:pin.protocolUnits,selectedAgents:pin.selectedAgents});
 assert(policy.selectedMask===7&&policy.allocationModel==='carry'&&policy.settledLamports>=BigInt(d.settlement.position.settledAfterLamports)&&String(policy.configRevision)===pin.revision
  &&policy.promotionRecipient===pin.promotionRecipient&&same(policy.rules,{...pin.rules,source:'on-chain-snapshot'}),'Captured promotion native counters or rules differ.');return policy;
}
