// Standard launch setup prerequisites only. Subsequent registration remains gated.
import assert from 'node:assert/strict';
import {isDeepStrictEqual as same} from 'node:util';
import {PublicKey} from '@solana/web3.js';
import nacl from 'tweetnacl';
import bs58 from 'bs58';
import {requireDevnetGenerationAdmission} from './devnet-generation-admission.mjs';
import {requireDevnetGenerationCustodyBootstrap,assertDevnetGenerationCustodyBootstrapCurrent} from './devnet-generation-custody.mjs';
import {requireMutableDevnetGenerationContext,assertDevnetGenerationReleaseCurrent} from './devnet-generation-registry.mjs';
import {devnetGenerationDigest,devnetGenerationDigests} from './devnet-generation-policy.mjs';
import {createGenerationLaunchAdmission} from './devnet-generation-launch.mjs';
import {requireLaunchSetupCommit} from './postgres/launch-setup.mjs';
import {requireLaunchServiceQuoteCommit} from './postgres/launch-service-quotes.mjs';
import * as factory from './postgres-store.mjs';
import {launchServiceExact as exact,readCustodyLaunchServicePolicy} from './custody-launch-service-quote.mjs';
import {deriveAgencyPolicyV3} from '../agency-mint-router-v3.js';
import {requireStandardLaunchArchive} from './custody-launch-wallet.mjs';
import {verifyStandardAgencyTerms,verifyStandardAgencyMint} from './custody-launch-agency.mjs';
import {standardDeveloperConfig,finalizedStandardDeveloperLock} from './custody-standard-developer.mjs';
import {verifyLaunchServiceFee} from './launch-service-fee-proof.mjs';
import {canonicalLaunchPolicy} from '../launch-policy-auth.js';
import {trackProcessOperation} from './process-lifecycle.mjs';
import {hasPromotionSetupEligibility,requirePromotionSetupEligibility,verifyPromotionSetupEligibility} from './custody-launch-promotion-setup.mjs';
const eligibilities=new WeakMap();
export function requireLaunchSetupContext(value){
 let context;try{context=requireMutableDevnetGenerationContext(value);}catch(error){
  assert(value&&Object.getPrototypeOf(value)===Object.prototype,'Actual private launch setup context required.');const d=Object.getOwnPropertyDescriptors(value);assert(Reflect.ownKeys(d).every(k=>typeof k==='string'&&d[k].enumerable&&'value'in d[k]),'Actual private launch setup context refuses accessors.');
  const generation=d.generation?.value,owned=requireDevnetGenerationAdmission(generation);context=requireMutableDevnetGenerationContext(owned.context);
  assert(value.store===owned.store&&value.connection===context.connection&&value.policy===owned.policy&&value.identity===factory.requirePostgresStoreIdentity(owned.store)&&same(value.binding,generation.publicDescriptor()),'Actual launch setup native owner differs.');
 }
 const bootstrap=requireDevnetGenerationCustodyBootstrap(context.custodyBootstrap);assert(bootstrap.connection===context.connection&&bootstrap.rewardStore===context.rewardStore&&bootstrap.policy===context.policy&&bootstrap.env===context.env,'Actual primary launch setup bootstrap differs.');
 assertDevnetGenerationCustodyBootstrapCurrent(context.custodyBootstrap,context);factory.requireOwnedLaunchSetupRepository(context.store);factory.requireOwnedLaunchServiceQuoteRepository(context.store);return context;
}
export function requireRewardVaultSetupEligibility(value,pins){
 if(hasPromotionSetupEligibility(value)){
  const p=exact(pins,['context','mint','setupId']),context=requireLaunchSetupContext(p.context);
  return requirePromotionSetupEligibility(value,{...p,context});
 }
 const saved=eligibilities.get(value);assert(saved,'Actual private reward vault setup eligibility required.');const p=exact(pins,['context','mint','setupId']),context=requireLaunchSetupContext(p.context);saved.check();assert(saved.context===context&&saved.facts.mint===p.mint&&saved.facts.setupId===p.setupId,'Reward vault setup eligibility owner differs.');return structuredClone(saved.facts);
}
export function verifyRewardVaultSetupEligibility(options){
 return trackProcessOperation('launch-setup-eligibility',async()=>{
  const input=exact(options,['context','mint','setupId']),context=requireLaunchSetupContext(input.context),{policy,store,connection,env}=context,g=policy.generation,digest=devnetGenerationDigests(policy).generationIdentityDigest;
  assert(typeof input.mint==='string'&&String(new PublicKey(input.mint))===input.mint&&typeof input.setupId==='string'&&/^[a-f0-9]{64}$/.test(input.setupId),'Exact reward vault setup scope required.');
  const setupRepository=factory.requireOwnedLaunchSetupRepository(store),quoteRepository=factory.requireOwnedLaunchServiceQuoteRepository(store),captured=readCustodyLaunchServicePolicy(context),launch=createGenerationLaunchAdmission({context});
  const check=()=>{assert.equal(requireLaunchSetupContext(context),context);assert.equal(factory.requireOwnedLaunchSetupRepository(store),setupRepository);assert.equal(factory.requireOwnedLaunchServiceQuoteRepository(store),quoteRepository);assert(same(readCustodyLaunchServicePolicy(context),captured),'Launch setup service policy changed.');};
  const after=async promise=>{const result=await promise;check();return result;};await after(assertDevnetGenerationReleaseCurrent(context));
  for(const name of ['FUNDED_V3_LAUNCH_ENABLED','FUNDED_V3_COLLECTION_ENABLED','FUNDED_V3_SETTLEMENT_ENABLED'])assert.equal(env[name],'true','Current protected V3 launch readiness required.');
  assert(env.FUNDED_V3_FEE_ROUTER_PROGRAM_ID===g.deployment.programId&&env.FUNDED_V3_PROGRAM_DATA_SHA256===g.deployment.programDataSha256,'Current protected V3 configuration differs.');
  // Enabled optional programs entail additional prerequisites and cannot be silently omitted.
  assert(env.FUNDED_V3_X_CLAIMS_ENABLED!=='true','X launch prerequisites are unsupported by standard setup.');
  const result=await after(setupRepository.read({mint:input.mint,generationId:g.generationId,generationIdentityDigest:digest})),row=requireLaunchSetupCommit(result.receipt,setupRepository);
  assert(row?.version===1&&row.setupId===input.setupId&&row.mint===input.mint&&row.kind==='reward-vault'&&row.stage==='native-created-setup-pending'&&row.financialAdmission===false,'Actual private reward vault setup required.');
  const {setupId,createdAt,...material}=row;assert.equal(devnetGenerationDigest({domain:'funded.launch.reward-vault.setup.v1',...material}),setupId,'Private setup original digest differs.');
  const binding={generationId:g.generationId,generationIdentityDigest:digest,genesisHash:g.genesisHash,programId:g.deployment.programId,programDataSha256:g.deployment.programDataSha256,authority:g.deployment.authority};assert(same(row.binding,binding),'Private setup generation differs.');
  const terms=canonicalLaunchPolicy(row.registration);assert(same(terms,row.canonicalPolicy)&&devnetGenerationDigest(terms)===row.launchPolicyHash,'Retained creator policy differs.');
  // Only the actual owned setup row chooses this branch. Its dedicated verifier
  // independently rereads that original and never accepts a caller mode flag.
  if(terms.promotion)return verifyPromotionSetupEligibility(input);
  if(captured.standardAgency)verifyStandardAgencyTerms(terms,captured.standardAgency);
  else assert(!terms.marketingAgency,'Pinned Standard agency policy required.');
  assert(!terms.promotion&&!terms.xUserId&&terms.solClaimPercent===0&&(terms.developerLockSeconds===undefined||captured.standardAgency),'Promotion, X and non-Standard developer prerequisites require their dedicated verifier.');
  const prepared=await after(launch.inspectLaunchPreparation({mint:row.mint,preparationId:row.preparationId}));assert(prepared.creator===row.creator&&prepared.metadataStatementHash===row.metadataStatementHash&&prepared.kind==='protected-v3-launch'&&prepared.absence.slot===row.absenceSlot,'Actual signed setup preparation differs.');
  const created=await after(launch.verifyNativeCreation({mint:row.mint,signature:row.native.signature,expectedKind:'protected-v3-launch'})),proof=created.proof;
  assert(proof.feePayer===row.creator&&proof.signature===row.native.signature&&proof.slot===row.native.slot&&proof.blockTime===row.native.blockTime&&proof.tokenProgram===row.native.tokenProgram&&proof.slot>g.baseline.slot&&proof.slot>prepared.absence.slot&&proof.blockTime>0,'Actual setup native birth differs.');
  const verified=await after(launch.verifyRegistrationPolicy({creation:created.creation,record:row.registration}));assert.equal(verified.launchPolicyHash,row.launchPolicyHash,'Actual signed setup creator policy differs.');
  const claim=terms.launchServiceFee;assert(claim,'Private launch service quote and creator-signed payment claim required.');
  const retained=await after(quoteRepository.read({quoteId:claim.quoteId,generationId:g.generationId,generationIdentityDigest:digest})),quote=requireLaunchServiceQuoteCommit(retained.receipt,quoteRepository);
  assert(quote?.version===1&&quote.kind==='standard-v3-launch-setup'&&quote.id===claim.quoteId&&quote.mint===row.mint&&quote.payer===row.creator&&same(quote.binding,binding)&&quote.cluster==='devnet'&&quote.genesisHash===g.genesisHash,'Actual private launch service quote scope differs.');
  assert(quote.servicePolicySha256===captured.servicePolicySha256&&same(quote.serviceFees,captured.serviceFees)&&quote.policyHash===captured.policyHash&&quote.amountLamports===captured.serviceFees.policy.launchLamports&&quote.recipient===captured.recipient&&Date.parse(quote.expiresAt)-Date.parse(quote.createdAt)===600000,'Private approved launch service economics differ.');
  assert(['policyHash','amountLamports','recipient'].every(k=>claim[k]===quote[k]),'Creator-signed service fee differs from private quote.');
  const tx=await after(connection.getTransaction(row.native.signature,{commitment:'finalized',maxSupportedTransactionVersion:1}));assert(tx?.slot===proof.slot&&tx.blockTime===proof.blockTime&&tx.meta?.err===null,'Actual finalized atomic launch transaction required.');
  const message=tx.transaction.message,keys=(message.staticAccountKeys||message.accountKeys||[]).map(k=>new PublicKey(k.pubkey||k)),count=message.header?.numRequiredSignatures,signatures=tx.transaction.signatures;
  assert(Number.isSafeInteger(count)&&count>=2&&signatures?.length===count&&signatures[0]===proof.signature&&String(keys[0])===row.creator&&keys.slice(0,count).some(k=>String(k)===row.mint)&&typeof message.serialize==='function','Native launch payer and mint signatures required.');
  const bytes=message.serialize();for(let n=0;n<count;n++){const signature=bs58.decode(signatures[n]);assert(signature.length===64&&nacl.sign.detached.verify(bytes,signature,keys[n].toBytes()),'Native launch transaction signature differs.');}
  if(captured.standardAgency){
   await after(requireStandardLaunchArchive({store,binding,setup:row,transaction:tx}));
   const address=deriveAgencyPolicyV3(binding.programId,row.mint).address;
   const account=await after(connection.getAccountInfoAndContext(address,{commitment:'finalized',minContextSlot:proof.slot}));
   assert(Number.isSafeInteger(account?.context?.slot)&&account.context.slot>=proof.slot,'Finalized Standard agency policy required.');
   verifyStandardAgencyMint(account.value,terms,captured.standardAgency);
  }
  const developerTokenLock=terms.developerLockSeconds===undefined?null:await after(finalizedStandardDeveloperLock({
   connection,proof,transaction:tx,terms,config:standardDeveloperConfig(g.deployment)}));
  const statuses=await after(connection.getSignatureStatuses([row.native.signature],{searchTransactionHistory:true})),status=statuses?.value?.[0];assert(status?.confirmationStatus==='finalized'&&status.err===null&&status.slot===proof.slot,'Actual finalized launch signature required.');
  const feeReceipt=verifyLaunchServiceFee({transaction:tx,signature:proof.signature,mint:row.mint,payer:row.creator,quote,cluster:'devnet'});
  await after(assertDevnetGenerationReleaseCurrent(context));check();const facts={version:1,setupId:row.setupId,mint:row.mint,sourceHash:row.setupId,preparationId:row.preparationId,creator:row.creator,launchPolicyHash:row.launchPolicyHash,metadataStatementHash:row.metadataStatementHash,native:row.native,binding,serviceQuoteId:quote.id,servicePolicySha256:captured.servicePolicySha256,...(captured.standardAgency?{standardAgency:true}:{}),...(developerTokenLock?{developerTokenLock}:{}),feeReceipt,registrationComplete:false,financialAdmission:false};
  const cap=Object.freeze({});eligibilities.set(cap,{context,facts:structuredClone(facts),check});return cap;
 });
}
