import test from 'node:test';
import assert from 'node:assert/strict';
import {Keypair,PublicKey,Transaction} from '@solana/web3.js';
import nacl from 'tweetnacl';
import bs58 from 'bs58';
import {custodyPromotionBuildFixture} from './helpers/custody-promotion-build-fixture.mjs';
import {buildCustodyPromotionLaunchTransaction} from '../server/custody-launch-promotion-build.mjs';
import {formatPromotionPolicyConsent} from '../server/custody-launch-promotion-consent-public.mjs';
import {canonicalLaunchPolicy,launchPolicyStatement} from '../launch-policy-auth.js';
import {custodyHash,decodeCustodyWire} from '../server/custody-native-costs.mjs';
import {v3AllocationPlan} from '../server/v3-allocation-plan.mjs';
import {agencyCategoryTargets,deriveAgencyPolicyV3,agencyDiscriminator} from '../agency-mint-router-v3.js';
import {deriveMintAutomationV3,buildInitializeMintAutomationV3} from '../mint-automation-v3.js';
import {buildManagedAutomation,projectedStandardFunding} from '../server/custody-standard-funding.mjs';
import {verifyStandardAgencyTerms} from '../server/custody-launch-agency.mjs';
import {encodeAgencyRules} from '../agency-rules-v3.js';
import {registerHooks} from 'node:module';
const api=await import('../server/custody-promotion-funding.mjs').catch(error=>{if(error.code==='ERR_MODULE_NOT_FOUND')return{};throw error;});
const key=n=>String(Keypair.fromSeed(new Uint8Array(32).fill(n)).publicKey);

async function fixture(t){
 const f=custodyPromotionBuildFixture(t),built=await buildCustodyPromotionLaunchTransaction(f.options);built.transaction.sign([f.payer,f.mint]);
 const wire=decodeCustodyWire(Buffer.from(built.transaction.serialize()).toString('base64')),registration=structuredClone(built.registration);
 registration.signature=registration.pumpFeeRoute.transaction=wire.signatures[0].signature;registration.policyStatement=launchPolicyStatement(registration);
 registration.policySignature=bs58.encode(nacl.sign.detached(new TextEncoder().encode(registration.policyStatement),f.payer.secretKey));
 const g={generationId:f.pins.generationId,cluster:'devnet',genesisHash:f.pins.genesisHash,deployment:{programId:f.pins.programId,programDataSha256:f.pins.programDataSha256,authority:f.pins.authority}},
  binding={generationId:g.generationId,generationIdentityDigest:f.pins.generationIdentityDigest,genesisHash:g.genesisHash,...g.deployment},walletPreparationId='c'.repeat(64),created=Date.now()-2000;
 const consent={version:1,kind:'promotion-v3-launch-consent',binding,walletPreparationId,mint:registration.mint,creator:registration.creatorWallet,messageHash:wire.messageHash,wireHash:wire.wireHash,reviewHash:'d'.repeat(64),
  launchPolicyHash:custodyHash(canonicalLaunchPolicy(registration)),policyStatement:registration.policyStatement,policySignature:registration.policySignature,signature:registration.signature,reviewExpiresAt:created+1000,
  reviewFacts:{},preparationId:custodyHash({kind:'promotion-v3-launch-consent',walletPreparationId}),createdAt:new Date(created).toISOString()};
 const native={slot:1000,transaction:{message:wire.transaction.message,signatures:wire.signatures.map(s=>s.signature)},meta:{err:null}};
 const launch={...registration,creator:registration.pumpFeeRoute.router,onchainVerified:true,creatorLaunchBurn:{...registration.creatorLaunchBurn,receipt:{version:1,signature:registration.signature,amountBaseUnits:f.options.nativeQuote.burnBaseUnits,atomicWithPumpLaunch:true,promotionPolicy:structuredClone(f.policy)}}};
 launch.creatorLaunchBurn.receipt.policyConsent=formatPromotionPolicyConsent({consent,record:launch,transaction:native,binding});
 const collected=bs58.encode(nacl.sign.detached(Buffer.from('synthetic collection'),f.payer.secretKey)),settled=bs58.encode(nacl.sign.detached(Buffer.from('synthetic settlement'),f.payer.secretKey)),gross='100000000';
 const collection={signature:collected,status:'collected',mint:launch.mint,programId:g.deployment.programId,claimId:'1'.repeat(64),collectedLamports:gross,slot:1500,custodyReservationId:'e'.repeat(64)};
 const categoryLamports=agencyCategoryTargets(gross,f.policy.promotionAgency.protocolUnits).map(String);
 const settlement={mint:launch.mint,programId:g.deployment.programId,status:'finalized',collectionSignature:collected,settlementSignature:settled,claim:key(71),claimId:collection.claimId,expectedLamports:gross,
  categoryLamports,allocationModel:'carry',authorization:'authority-fixed-policy',slot:1600,blockTime:1797340000,custodyReservationId:'f'.repeat(64),
  referralUpline:[key(73),key(74)],referralSnapshotHash:'a'.repeat(64),referralUplineStatus:'verified',referralQualifiedAtMs:1797340000000,
  position:{settledBeforeLamports:'0',settledAfterLamports:gross,creatorPoolBeforeLamports:'0',creatorPoolAfterLamports:categoryLamports[0]}};
 settlement.allocationPlan=v3AllocationPlan({launch,settlement});
 Object.assign(settlement,{cluster:'devnet',genesisHash:g.genesisHash,signature:settled,router:launch.pumpFeeRoute.router,policy:String(deriveAgencyPolicyV3(g.deployment.programId,launch.mint).address)});
 const env={FUNDED_V3_OPERATIONS_RECIPIENT:key(72),FUNDED_V3_AUTO_DISBURSEMENT_ENABLED:'true',FUNDED_V3_COMMUNITY_FUNDING_ENABLED:'true',FUNDED_V3_CREATOR_REWARD_FUNDING_ENABLED:'true',FUNDED_V3_AGENCY_ENABLED:'true'};
 return{...f,g,binding,launch,collection,settlement,env,sourceHash:'9'.repeat(64),options:{g,binding,env,sourceHash:'9'.repeat(64),launch,collection,settlement,kind:'community'}};
}

test('captured promotion funding projects exact allocation and frozen recipients without Standard labels or repricing',async t=>{
 assert.equal(typeof api.projectedPromotionFunding,'function');const f=await fixture(t);let touched=0;
 f.g.deployment.keeper=key(76);
 Object.defineProperty(f.env,'FUNDED_LAUNCH_PROMOTION_POLICY_FILE',{enumerable:true,get(){touched++;throw Error('TODAYS OFFER MUST NOT BE READ');}});
 const community=api.projectedPromotionFunding(f.options),holder=api.projectedPromotionFunding({...f.options,kind:'holder-reward'});
 assert.equal(community.descriptor.allocation.amount,f.settlement.allocationPlan.protocol.communityLamports);assert.equal(holder.descriptor.allocation.amount,f.settlement.allocationPlan.creatorDirected.holderLamports);
 assert.equal(community.descriptor.financialAdmission,false);assert(!Object.hasOwn(community.descriptor,'standard'));assert(!Object.hasOwn(community.terms,'standardAgency'));
 assert.equal(community.descriptor.promotion.consentId,f.launch.creatorLaunchBurn.receipt.policyConsent.consentId);assert.equal(community.descriptor.promotion.launchPolicyHash,f.launch.creatorLaunchBurn.receipt.policyConsent.launchPolicyHash);
 assert.equal(community.terms.recipients[0],f.env.FUNDED_V3_OPERATIONS_RECIPIENT);assert.deepEqual(community.terms.recipients.slice(1),[...f.settlement.referralUpline,String(PublicKey.default)]);
 assert.deepEqual(api.projectedPromotionFunding(f.options),community);assert.equal(touched,0);
 for(const kind of ['operations','creator-wallet','referral-1','referral-2']){
  const paid=api.projectedPromotionFunding({...f.options,kind}),standard=projectedStandardFunding({...f.options,kind});
  assert.deepEqual(paid.descriptor.allocation,standard.descriptor.allocation);assert.notEqual(paid.descriptor.intentHash,standard.descriptor.intentHash);
 }
});

test('captured promotion funding rejects altered consent cross-generation rows and paid Standard mode confusion',async t=>{
 assert.equal(typeof api.projectedPromotionFunding,'function');const f=await fixture(t);
 for(const fault of ['signature','consent-id','binding','split','agents','allocation','unknown-kind']){
  const options=structuredClone(f.options);
  if(fault==='signature')options.launch.creatorLaunchBurn.receipt.policyConsent.policySignature=bs58.encode(new Uint8Array(64).fill(7));
  if(fault==='consent-id')options.launch.creatorLaunchBurn.receipt.policyConsent.consentId='b'.repeat(64);
  if(fault==='binding')options.binding.generationIdentityDigest='b'.repeat(64);
  if(fault==='split')options.launch.pumpFeeRoute.protocolSplit.agencyPercent=0;
  if(fault==='agents')options.launch.marketingAgency.selectedAgents=['buyback-100k','buyback-300k'];
  if(fault==='allocation')options.settlement.allocationPlan.protocol.communityLamports='1';if(fault==='unknown-kind')options.kind='agency';
  assert.throws(()=>api.projectedPromotionFunding(options));
 }
 assert.throws(()=>verifyStandardAgencyTerms(canonicalLaunchPolicy(f.launch),f.policy.promotionAgency));
});

test('promotion automation keeps the common native PDA and exact authority packet but has a distinct intent domain',async t=>{
 assert.equal(typeof api.buildPromotionAutomation,'function');const f=await fixture(t),{descriptor:d,terms}=api.projectedPromotionFunding(f.options),blockhash=key(75);
 const built=api.buildPromotionAutomation(d,terms,blockhash),expected=buildInitializeMintAutomationV3({programId:d.programId,mint:d.mint,authority:d.authority,creator:terms.creator,policy:deriveAgencyPolicyV3(d.programId,d.mint).address,recipients:terms.recipients});
 assert.equal(String(built.automation),String(deriveMintAutomationV3(d.programId,d.mint)));assert.equal(built.transaction.instructions.length,1);
 assert(built.transaction.instructions[0].data.equals(expected.instruction.data));assert.equal(String(built.transaction.feePayer),d.authority);
 const wire=decodeCustodyWire(built.transaction.serialize({requireAllSignatures:false,verifySignatures:false}).toString('base64'));assert.deepEqual(wire.requiredSigners,[d.authority]);assert.equal(wire.signatures.length,0);
 const std={...d,standard:{recipientsHash:d.promotion.recipientsHash}};delete std.promotion;
 assert.notEqual(built.intentHash,buildManagedAutomation(std,terms,blockhash).intentHash);
 assert.throws(()=>api.buildPromotionAutomation({...d,standard:{}},terms,blockhash));
 assert.throws(()=>api.buildPromotionAutomation(d,{...terms,standardAgency:{}},blockhash));
});

test('promotion funding validates actual native mask seven captured rules and immutable automation recipients',async t=>{
 assert.equal(typeof api.verifyPromotionFundingPolicy,'function');const f=await fixture(t),projected=api.projectedPromotionFunding(f.options),d=projected.descriptor,terms={...projected.terms,policy:canonicalLaunchPolicy(f.launch),promotionAgency:f.policy.promotionAgency};
 const data=Buffer.alloc(663),pin=f.policy.promotionAgency,policy=deriveAgencyPolicyV3(d.programId,d.mint);agencyDiscriminator('MintAgencyPolicyV3').copy(data);
 [d.mint,terms.creator,d.authority].forEach((k,n)=>new PublicKey(k).toBuffer().copy(data,8+n*32));pin.protocolUnits.forEach((n,i)=>data.writeUInt32LE(n,104+i*4));
 data.writeBigUInt64LE(BigInt(f.collection.collectedLamports),132);f.settlement.categoryLamports.forEach((n,i)=>data.writeBigUInt64LE(BigInt(n),140+i*8));
 [4000000,4000000,0].forEach((n,i)=>data.writeUInt32LE(n,268+i*4));data[304]=7;new PublicKey(pin.promotionRecipient).toBuffer().copy(data,342);data.writeBigUInt64LE(BigInt(pin.revision),374);data[382]=policy.bump;encodeAgencyRules(pin.rules).copy(data,623);
 const account={owner:new PublicKey(d.programId),executable:false,data};assert.equal(api.verifyPromotionFundingPolicy(account,d,terms).selectedMask,7);
 for(const offset of [304,342,374,631]){const changed=Buffer.from(data);changed[offset]^=1;assert.throws(()=>api.verifyPromotionFundingPolicy({...account,data:changed},d,terms));}
 const auto=Buffer.alloc(233);Buffer.from('668959b59cb1e7ba','hex').copy(auto);[d.mint,terms.creator,String(policy.address),...terms.recipients].forEach((k,n)=>new PublicKey(k).toBuffer().copy(auto,8+n*32));
 auto[232]=PublicKey.findProgramAddressSync([Buffer.from('mint-automation-v3'),new PublicKey(d.mint).toBuffer()],new PublicKey(d.programId))[1];
 api.verifyPromotionAutomation({owner:account.owner,executable:false,data:auto},d,terms);const changed=Buffer.from(auto);changed[104]^=1;assert.throws(()=>api.verifyPromotionAutomation({owner:account.owner,executable:false,data:changed},d,terms));
});

test('private promotion funding refuses serialized source capability before repository access',async()=>{
 assert.equal(typeof api.verifyPromotionFundingSource,'function');let touched=0;
 const context={};Object.defineProperty(context,'store',{get(){touched++;throw Error('UNOWNED REPOSITORY');}});
 await assert.rejects(api.verifyPromotionFundingSource({store:{},context,generation:{},g:{},binding:{},sourceHash:'a'.repeat(64),tuple:{launch:{mint:key(79)},collection:{},settlement:{}},kind:'community',sourceEligibility:{descriptor:{promotion:{verified:true}}}}),/private|actual|eligibility/i);
 assert.equal(touched,0);
});

async function logicalFunding(t){
 const f=await fixture(t),projected=api.projectedPromotionFunding(f.options),cap=Object.freeze({}),store={},generation={},context={store,policy:{generation:f.g},env:f.env,custodyBootstrap:{}};
 const promotion=Object.fromEntries(['promotionReceiptHash','agencyRevision','consentId','reviewHash','launchPolicyHash','walletPreparationId'].map(k=>[k,projected.descriptor.promotion[k]]));
 const facts={descriptor:{version:1,...f.binding,mint:f.launch.mint,sourceHash:f.sourceHash,promotion,financialAdmission:false},terms:{creator:f.launch.creatorWallet,split:projected.terms.split,policy:projected.terms.policy,promotionAgency:projected.terms.promotionAgency},financialAdmission:false};
 const source={sourceHash:f.sourceHash,generationIdentityDigest:f.binding.generationIdentityDigest,promotion,promotionAgency:projected.terms.promotionAgency,marketingAgency:f.launch.marketingAgency,terms:{feeDistribution:f.launch.feeDistribution},collectionHash:custodyHash(f.collection)};
 const original=(reservationId,signature,nativeEvidence)=>structuredClone({reservationId,request:{generationId:f.g.generationId,generationIdentityDigest:f.binding.generationIdentityDigest,genesisHash:f.g.genesisHash,authority:f.g.deployment.authority,sources:[{kind:'protected-v3-launch',mint:f.launch.mint,sourceHash:f.sourceHash}]},original:{signature},terminal:{outcome:'succeeded',nativeEvidence}});
 const rows=new Map([
  [f.collection.custodyReservationId,original(f.collection.custodyReservationId,f.collection.signature,{kind:'exact-pump-curve-sol-collection-v1',source:structuredClone(source),collection:f.collection})],
  [f.settlement.custodyReservationId,original(f.settlement.custodyReservationId,f.settlement.settlementSignature,{kind:'exact-v3-settlement-sol-v1',source:structuredClone(source),proof:structuredClone(f.settlement),allocationPlan:f.settlement.allocationPlan})],
 ]);
 const state={valid:true,cap,context,generation,store,facts,rows,repo:{},identity:{},storeIdentity:{},getters:0,reads:0,capChecks:0,refReads:0,referralFacts:{snapshotHash:f.settlement.referralSnapshotHash,status:f.settlement.referralUplineStatus,upline:[...f.settlement.referralUpline]},projection:structuredClone({launches:{[f.launch.mint]:f.launch},v3Settlements:{[f.settlement.settlementSignature]:f.settlement}}),fault:null};
 const controlURL='data:text/javascript,'+encodeURIComponent('export const state={};')+'#'+crypto.randomUUID(),control=await import(controlURL);Object.assign(control.state,state);const s=control.state;
 const shim=code=>'data:text/javascript,'+encodeURIComponent(`import assert from 'node:assert/strict';import {state as s} from ${JSON.stringify(controlURL)};${code}`),url=new URL('../server/custody-promotion-funding.mjs?logical='+crypto.randomUUID(),import.meta.url).href;
 // Scoped privileged-loader owners/capabilities only. Actual packet crypto and
 // allocation math stay real; this does not qualify actual SQL/native lineage.
 const replacements=new Map([
  ['./custody-launch-promotion-source.mjs',shim("export function requirePromotionSourceEligibility(v,p){s.capChecks++;assert(s.valid&&v===s.cap&&p.context===s.context&&p.generation===s.generation&&p.mint===s.facts.descriptor.mint&&p.sourceHash===s.facts.descriptor.sourceHash,'Actual scoped logical capability required');return structuredClone(s.facts);}")],
  ['./postgres-store.mjs',shim("export function requirePostgresStoreIdentity(v){assert(v===s.store);return s.storeIdentity;}export function requireOwnedCustodyReservationRepository(v){s.getters++;assert(v===s.store);return s.repo;}export function requireOwnedWalletReferralIdentityRepository(v){s.getters++;assert(v===s.store);return s.identity;}")],
 ]);
 s.repo.read=async scope=>{s.reads++;assert.equal(scope.genesisHash,f.g.genesisHash);assert.equal(scope.authority,f.g.deployment.authority);const result=structuredClone(s.rows.get(scope.reservationId));if(s.fault)await s.fault('reservation');return result;};
 s.identity.readUpline=async input=>{s.refReads++;assert.deepEqual(input,{binding:{generationId:f.g.generationId,generationIdentityDigest:f.binding.generationIdentityDigest},wallet:f.launch.creatorWallet,qualifiedAtMs:f.settlement.referralQualifiedAtMs});if(s.fault)await s.fault('referral');return s.identity;};
 s.identity.inspectUpline=proof=>{assert.equal(proof,s.identity);return structuredClone(s.referralFacts);};
 store.read=async()=>{if(s.fault)await s.fault('store');return structuredClone(s.projection);};
 const hook=registerHooks({resolve(specifier,parent,next){const replacement=parent.parentURL===url&&replacements.get(specifier);return replacement?{url:replacement,shortCircuit:true}:next(specifier,parent);}});let module;try{module=await import(url);}finally{hook.deregister();}
 return{...f,module,state:s,projected,options:{store,context,generation,g:f.g,binding:f.binding,sourceHash:f.sourceHash,tuple:{launch:f.launch,collection:f.collection,settlement:f.settlement},kind:'community',sourceEligibility:cap}};
}

test('logical private promotion funding rejoins exact originals and frozen first-settlement referral without repricing',async t=>{
 assert.equal(typeof api.verifyPromotionFundingSource,'function');const f=await logicalFunding(t);
 Object.defineProperty(f.options.context.env,'FUNDED_LAUNCH_PROMOTION_POLICY_FILE',{get(){throw Error('NO CURRENT OFFER');}});
 assert.deepEqual(await f.module.verifyPromotionFundingSource(f.options),f.projected);assert.equal(f.state.reads,2);assert.equal(f.state.refReads,1);assert(f.state.capChecks>=10);
});

test('logical private promotion funding rejects private proof substitutions and mode confusion',async t=>{
 assert.equal(typeof api.verifyPromotionFundingSource,'function');
 for(const fault of ['collection-signature','collection-copy','generation','source','paid-pin','standard','allocation','proof','missing-categories','first-cutoff','upline','duplicate-first','missing-original']){
  const f=await logicalFunding(t),c=f.state.rows.get(f.collection.custodyReservationId),s=f.state.rows.get(f.settlement.custodyReservationId);
  if(fault==='collection-signature')c.original.signature=f.settlement.settlementSignature;
  if(fault==='collection-copy')c.terminal.nativeEvidence.collection.slot++;
  if(fault==='generation')s.request.generationIdentityDigest='1'.repeat(64);
  if(fault==='source')s.terminal.nativeEvidence.source.sourceHash='1'.repeat(64);
  if(fault==='paid-pin')s.terminal.nativeEvidence.source.promotion.agencyRevision='99';
  if(fault==='standard')s.terminal.nativeEvidence.source.standardAgency=f.policy.promotionAgency;
  if(fault==='allocation')s.terminal.nativeEvidence.allocationPlan.grossLamports='1';
  if(fault==='proof')s.terminal.nativeEvidence.proof.categoryLamports[0]='1';
  if(fault==='missing-categories')delete s.terminal.nativeEvidence.proof.categoryLamports;
  if(fault==='first-cutoff')s.terminal.nativeEvidence.proof.blockTime++;
  if(fault==='upline')f.state.identity.inspectUpline=()=>({snapshotHash:f.settlement.referralSnapshotHash,status:'verified',upline:[]});
  if(fault==='duplicate-first')f.state.projection.v3Settlements.duplicate=structuredClone(f.settlement);
  if(fault==='missing-original')f.state.rows.delete(f.settlement.custodyReservationId);
  await assert.rejects(f.module.verifyPromotionFundingSource(f.options),undefined,fault);
 }
});

test('logical private promotion funding pins tuple before awaits and refuses changed owner or final projection',async t=>{
 assert.equal(typeof api.verifyPromotionFundingSource,'function');
 const f=await logicalFunding(t);let once=false;
 f.state.fault=async stage=>{if(stage==='reservation'&&!once){once=true;f.options.tuple.settlement.referralUpline.length=0;f.options.tuple.collection.slot++;}};
 assert.deepEqual(await f.module.verifyPromotionFundingSource(f.options),f.projected);
 for(const stage of ['reservation','store','referral']){
  const q=await logicalFunding(t);q.state.fault=async at=>{if(at===stage)q.state.valid=false;};await assert.rejects(q.module.verifyPromotionFundingSource(q.options),/capability/i);
 }
 const q=await logicalFunding(t);q.state.fault=async at=>{if(at==='referral')q.state.projection.v3Settlements[q.settlement.settlementSignature].categoryLamports[0]='1';};
 await assert.rejects(q.module.verifyPromotionFundingSource(q.options));
});

test('logical later paid funding requires the private first-settlement original and preserves common withdrawal aliases',async t=>{
 const setup=async()=>{
  const f=await logicalFunding(t),initial=structuredClone(f.settlement),initialRow=structuredClone(f.state.rows.get(f.settlement.custodyReservationId));
  initial.custodyReservationId='4'.repeat(64);initial.settlementSignature=initial.signature=bs58.encode(nacl.sign.detached(Buffer.from('earlier synthetic settlement'),f.payer.secretKey));initial.slot=1550;
  initial.allocationPlan=v3AllocationPlan({launch:f.launch,settlement:initial});
  initialRow.reservationId=initial.custodyReservationId;initialRow.original.signature=initial.signature;initialRow.terminal.nativeEvidence.proof=structuredClone(initial);initialRow.terminal.nativeEvidence.allocationPlan=initial.allocationPlan;
  f.state.rows.set(initial.custodyReservationId,initialRow);f.state.projection.v3Settlements[initial.signature]=initial;
  const position=f.settlement.position;position.settledBeforeLamports=position.settledAfterLamports;position.settledAfterLamports=String(BigInt(position.settledAfterLamports)*2n);position.creatorPoolBeforeLamports=position.creatorPoolAfterLamports;position.creatorPoolAfterLamports=String(BigInt(position.creatorPoolAfterLamports)*2n);
  f.settlement.allocationPlan=v3AllocationPlan({launch:f.launch,settlement:f.settlement});f.state.projection.v3Settlements[f.settlement.signature]=structuredClone(f.settlement);
  const current=f.state.rows.get(f.settlement.custodyReservationId);current.terminal.nativeEvidence.proof=structuredClone(f.settlement);current.terminal.nativeEvidence.allocationPlan=structuredClone(f.settlement.allocationPlan);
  return{...f,initial,initialRow};
 };
 const f=await setup(),result=await f.module.verifyPromotionFundingSource(f.options);assert.equal(f.state.reads,3);assert.equal(f.state.refReads,1);
 assert.equal(result.descriptor.allocation.withdrawalId,projectedStandardFunding({...f.options,...f.options.tuple,env:f.env}).descriptor.allocation.withdrawalId);
 for(const fault of ['missing-first','first-signature','first-source','first-cutoff']){
  const q=await setup();if(fault==='missing-first')q.state.rows.delete(q.initial.custodyReservationId);
  if(fault==='first-signature')q.initialRow.original.signature=q.settlement.signature;
  if(fault==='first-source')q.initialRow.terminal.nativeEvidence.source.promotion.consentId='7'.repeat(64);
  if(fault==='first-cutoff')q.initialRow.terminal.nativeEvidence.proof.blockTime++;
  await assert.rejects(q.module.verifyPromotionFundingSource(q.options),undefined,fault);
 }
});

test('logical private paid funding rejects mismatched capability scope and repository replacement across awaits',async t=>{
 for(const fault of ['mint','sourceHash','generation','store','repository','identity','flag','recipient']){
  const f=await logicalFunding(t);
  if(fault==='mint')f.options.tuple.launch.mint=key(79);
  if(fault==='sourceHash')f.options.sourceHash='1'.repeat(64);
  if(fault==='generation')f.options.generation={};
  if(fault==='store')f.options.store={};
  if(['repository','identity','flag','recipient'].includes(fault))f.state.fault=async()=>{
   if(fault==='repository')f.state.repo={};if(fault==='identity')f.state.storeIdentity={};
   if(fault==='flag')f.options.context.env.FUNDED_V3_COMMUNITY_FUNDING_ENABLED='false';
   if(fault==='recipient')f.options.context.env.FUNDED_V3_OPERATIONS_RECIPIENT=key(79);
  };
  await assert.rejects(f.module.verifyPromotionFundingSource(f.options),undefined,fault);
 }
});
