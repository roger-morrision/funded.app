// Fixed paid-promotion evidence and immutable originals. This module neither
// posts nor grants source admission, signer access, reservation or transport.
import assert from 'node:assert/strict';
import {isDeepStrictEqual as same} from 'node:util';
import {PublicKey} from '@solana/web3.js';
import {requireDevnetGenerationCustodyResident,requireDevnetGenerationCustodyBootstrap,assertDevnetGenerationCustodyBootstrapCurrent} from './devnet-generation-custody.mjs';
import {requireDevnetGenerationAdmission} from './devnet-generation-admission.mjs';
import {requireDevnetGenerationRegistryContext} from './devnet-generation-registry.mjs';
import {devnetGenerationDigests,devnetGenerationDigest as hash} from './devnet-generation-policy.mjs';
import * as factory from './postgres-store.mjs';
import {requireCustodyPreparationCommit} from './postgres/custody-preparations.mjs';
import {requireAgencyDeliveryOutboxSnapshot} from './postgres/agency-delivery-outbox.mjs';
import {verifyPromotionSourceEligibility,requirePromotionSourceEligibility} from './custody-launch-promotion-source.mjs';
import {readAgencyMintContext} from './agency-mint-context.mjs';
import {buildXPost} from './x-post-content.mjs';
import {normalizeXPostEvent} from './x-post-store.mjs';
import {allocationAuditHash} from './allocation-audit-hash.mjs';
import {requireExactAgencyPromotionDelivery} from './agency-promotion-delivery.mjs';
import {MARKETING_AGENCY_POLICY} from '../config/marketing-agency.js';
import {readSolCreditLamportsV3} from '../agency-mint-router-v3.js';
import {SOLANA_GENESIS} from '../solana-network.js';
import {trackProcessOperation} from './process-lifecycle.mjs';

const caps=new WeakMap(),mutations=new WeakMap(),hex=v=>typeof v==='string'&&/^[a-f0-9]{64}$/.test(v),u64=v=>typeof v==='string'&&/^(0|[1-9]\d{0,19})$/.test(v)&&BigInt(v)<=0xffffffffffffffffn;
function exact(value,names){
 assert(value&&Object.getPrototypeOf(value)===Object.prototype,'Exact promotion billing input required.');const d=Object.getOwnPropertyDescriptors(value);
 assert(Reflect.ownKeys(d).length===names.length&&names.every(k=>d[k]?.enumerable&&Object.hasOwn(d[k],'value')),'Exact promotion billing fields required.');return Object.fromEntries(names.map(k=>[k,d[k].value]));
}
function data(value){
 let nodes=0;const seen=new Set();const visit=(v,depth=0)=>{
  assert(++nodes<=8192&&depth<20,'Bounded billing data required.');if(v===null||typeof v==='boolean')return v;
  if(typeof v==='string'){assert(v.length<=32768);return v;}if(typeof v==='number'){assert(Number.isFinite(v));return v;}
  const array=Array.isArray(v);assert(v&&typeof v==='object'&&Object.getPrototypeOf(v)===(array?Array.prototype:Object.prototype)&&!seen.has(v),'Plain billing data required.');seen.add(v);
  const d=Object.getOwnPropertyDescriptors(v),names=Reflect.ownKeys(d);assert(names.length<=2048);const field=k=>{assert(d[k]?.enumerable&&Object.hasOwn(d[k],'value'),'Billing accessors refused.');return visit(d[k].value,depth+1);};
  const out=array?(assert(names.length===d.length.value+1),Array.from({length:d.length.value},(_,n)=>field(n))):Object.fromEntries(names.map(k=>{assert(typeof k==='string');return[k,field(k)];}));seen.delete(v);return out;
 };const out=visit(value);assert(Buffer.byteLength(JSON.stringify(out))<=131072,'Billing data byte bound exceeded.');return out;
}
const canonicalKey=v=>{assert(typeof v==='string'&&String(new PublicKey(v))===v&&v!==String(PublicKey.default),'Canonical billing address required.');return v;};
function owner(wrapper){
 const p=exact(wrapper,['store','generation','connection','identity','policy','binding']),a=requireDevnetGenerationAdmission(p.generation),context=requireDevnetGenerationRegistryContext(a.context);
 assert(p.store===a.store&&p.connection===context.connection&&p.policy===a.policy&&p.identity===factory.requirePostgresStoreIdentity(a.store)&&same(p.binding,p.generation.publicDescriptor()),'Actual private promotion billing owner required.');
 assert(context.store===a.store&&context.policy===a.policy&&context.custodyBootstrap&&!context.priceBootstrap&&!context.residentBootstrap,'Actual primary promotion billing context required.');
 const bootstrap=requireDevnetGenerationCustodyBootstrap(context.custodyBootstrap);assert(bootstrap.policy===a.policy&&bootstrap.env===context.env&&bootstrap.connection===p.connection&&bootstrap.rewardStore===context.rewardStore,'Actual promotion billing bootstrap required.');
 assertDevnetGenerationCustodyBootstrapCurrent(context.custodyBootstrap,context);p.generation.assertStoreBindings({store:p.store,rewardStore:context.rewardStore});
 const isolation=factory.requirePostgresStoreIsolation(p.store);assert(isolation.component==='custody'&&isolation.policy===a.policy,'Actual isolated billing store required.');
 const d=Object.getOwnPropertyDescriptors(context.env);for(const name of ['FUNDED_DEVNET_PROMOTION_LAUNCH_ENABLED','FUNDED_V3_AGENCY_ENABLED'])assert(d[name]?.enumerable&&Object.hasOwn(d[name],'value')&&d[name].value==='true','Optional promotion billing disabled.');
 return{...p,actual:a,context,g:a.policy.generation,digests:devnetGenerationDigests(a.policy)};
}
function repositories(o){return{preparations:factory.requireOwnedCustodyPreparationRepository(o.store),outbox:factory.requireOwnedAgencyDeliveryOutboxRepository(o.store),reservations:factory.requireOwnedCustodyReservationRepository(o.store)};}
function binding(o){return{generationId:o.g.generationId,generationIdentityDigest:o.digests.generationIdentityDigest,genesisHash:o.g.genesisHash,...o.g.deployment,runtimeReleaseDigest:o.digests.runtimeReleaseDigest};}
// Only this module can mint an insertion callback. The repository must retain
// its existing prepare INSERT-only/readback path; no update or refresh kind.
export function requireCustodyPromotionBillingMutation(work){assert(mutations.has(work),'Actual private promotion billing transition required.');return'prepare';}
function transition(work){mutations.set(work,true);return work;}
function checkOwner(wrapper,o,repos){const now=owner(wrapper);assert(now.identity===o.identity&&now.context===o.context&&same(binding(now),binding(o))&&same(repositories(now),repos),'Promotion billing owner/release/repositories changed.');}
async function readRow(repos,id){assert(hex(id),'Exact billing intent identity required.');const result=await repos.preparations.read({preparationId:id,aliasKeys:[]}),saved=requireCustodyPreparationCommit(result.receipt,repos.preparations);assert(saved.preparationId===id);return saved.row;}
function intentOf(raw,o){
 const row=data(exact(raw,['version','kind','preparationId','binding','mint','sourceHash','promotionReceiptHash','sequence','amountLamports','promotionRecipient','agencyRevision','agencyFingerprint','fundingProofHash','fundingBefore','providerConfigHash','event','eventHash','createdAt']));
 assert(row.version===1&&row.kind==='agency-promotion-billing-intent-v1'&&same(row.binding,binding(o))&&row.binding.genesisHash===SOLANA_GENESIS.devnet,'Retained billing generation/release differs.');
 canonicalKey(row.mint);canonicalKey(row.promotionRecipient);assert([row.sourceHash,row.promotionReceiptHash,row.agencyFingerprint,row.fundingProofHash,row.providerConfigHash,row.eventHash].every(hex)&&Number.isSafeInteger(row.sequence)&&row.sequence>=0&&row.sequence<0xffffffff&&u64(row.amountLamports)&&BigInt(row.amountLamports)>0&&u64(row.agencyRevision),'Retained billing economics invalid.');
 assert(row.preparationId===hash({kind:row.kind,generationIdentityDigest:row.binding.generationIdentityDigest,mint:row.mint,sequence:row.sequence})&&row.event.id===`agency:${row.mint}:0:${row.sequence}`&&row.event.kind==='agency_promotion'&&row.event.cluster==='devnet'&&same(normalizeXPostEvent(row.event),row.event)&&allocationAuditHash(row.event)===row.eventHash,'Retained billing original identity differs.');
 assert(Number.isSafeInteger(Date.parse(row.createdAt))&&new Date(row.createdAt).toISOString()===row.createdAt&&row.event.occurredAt===row.createdAt&&hash(row.fundingBefore)===row.fundingProofHash&&Array.isArray(row.fundingBefore.creditLamports)&&row.fundingBefore.creditLamports.length===8&&row.fundingBefore.creditLamports.every(n=>n==='0'),'Retained billing time/funding differs.');return row;
}
async function providerConfiguration(o){
 // Fixed reviewed helpers only. Their absence refuses; callers cannot replace
 // transport, credentials, endpoints or observation with a callback/JSON ACK.
 const configModule=await import('./custody-agency-delivery-config.mjs'),httpModule=await import('./custody-agency-delivery-http.mjs');
 const config=configModule.readAgencyDeliveryConfiguration(o.context.env);
 assert(config.cluster==='devnet'&&config.genesisHash===o.g.genesisHash&&config.generationId===o.g.generationId&&config.programId===o.g.deployment.programId&&config.programDataSha256===o.g.deployment.programDataSha256&&config.apiOrigin==='https://api.x.com'&&config.publicOrigin==='https://funded.vip'&&config.outboxAccount==='fundedvip','Exact fixed provider configuration required.');return{...configModule,...httpModule,config,configHash:allocationAuditHash(config)};
}
function legacy(state,mint){
 // Public completion labels cannot establish a native terminal or migration.
 // Retain every matching legacy obligation, including its original key.
 const prefix=`agency:${mint}`,matches=([id,row])=>id===prefix||id.startsWith(prefix+':')||row?.mint===mint||row?.intent?.mint===mint;
 assert(!['v3AgencyPromotions','v3AgencyExecutions'].some(bucket=>Object.entries(state[bucket]||{}).some(matches)),'Retained legacy agency original requires a proved migration contract; no new billing intent.');
}
async function evidence(wrapper,o,repos,mint,sourceHash){
 await o.generation.assertReleaseCurrent();const state=await o.store.read();legacy(state,mint);const record=state.launches?.[mint],sealed=state.devnetGenerationSources?.['protected-v3-launch:'+mint];
 assert(record&&hex(sealed?.sourceHash)&&(!sourceHash||sealed.sourceHash===sourceHash),'Actual sealed paid billing source required.');
 const eligibility=await verifyPromotionSourceEligibility({context:o.context,generation:o.generation,mint,sourceHash:sealed.sourceHash}),source=requirePromotionSourceEligibility(eligibility,{context:o.context,generation:o.generation,mint,sourceHash:sealed.sourceHash});
 assert(source.descriptor.promotion&&source.terms.promotionAgency&&!Object.hasOwn(source.descriptor,'standard')&&!Object.hasOwn(source.terms,'standardAgency'),'Distinct paid promotion billing source required.');
 const funding=await readAgencyMintContext({connection:o.connection,state,mint,programId:o.g.deployment.programId,approvedHash:o.g.deployment.programDataSha256,authority:o.g.deployment.authority});
 assert(funding.verified&&funding.cluster==='devnet'&&funding.programDataSha256===o.g.deployment.programDataSha256&&funding.policy.selectedMask===7&&String(funding.policy.configRevision)===source.terms.promotionAgency.revision&&funding.policy.promotionRecipient===source.terms.promotionAgency.promotionRecipient&&same(funding.policy.rules,{...source.terms.promotionAgency.rules,source:'on-chain-snapshot'})&&funding.promotionRecipientReady,'Actual immutable promotion agency funding differs.');
 // Native readers above reprove actual collection/settlement bytes and counters.
 // Independently join every indexed funding original to the owned private SQL
 // reservations, so public allocation JSON or a vault donation cannot grant it.
 for(const settlement of Object.values(state.v3Settlements||{}).filter(r=>r?.mint===mint&&r.status==='finalized')){
  const collection=state.collections?.[settlement.collectionSignature];
  for(const [record,signature,kind] of [[collection,collection?.signature,'exact-pump-curve-sol-collection-v1'],[settlement,settlement.settlementSignature,'exact-v3-settlement-sol-v1']]){
   assert(hex(record?.custodyReservationId),'Actual private paid funding reservation required.');const r=await repos.reservations.read({genesisHash:o.g.genesisHash,authority:o.g.deployment.authority,reservationId:record.custodyReservationId}),native=r?.terminal?.nativeEvidence;
   assert(r?.reservationId===record.custodyReservationId&&r.terminal?.outcome==='succeeded'&&r.original?.signature===signature&&native?.kind===kind&&r.request?.generationId===o.g.generationId&&r.request.generationIdentityDigest===o.digests.generationIdentityDigest&&r.request.genesisHash===o.g.genesisHash&&r.request.authority===o.g.deployment.authority&&same(r.request.sources,[{kind:'protected-v3-launch',mint,sourceHash:sealed.sourceHash}])&&native.source?.sourceHash===sealed.sourceHash&&same(native.source.promotion,source.descriptor.promotion),'Retained exact private paid funding original differs.');
   if(kind==='exact-pump-curve-sol-collection-v1')assert(same(native.collection,collection),'Private paid collection projection differs.');
   else assert(same(native.allocationPlan,settlement.allocationPlan)&&native.source.collectionHash===hash(collection)&&native.proof?.signature===signature&&native.proof.mint===mint&&native.proof.slot===settlement.slot,'Private paid settlement projection differs.');
  }
 }
 assert(funding.proofs.length>1,'Indexed native paid settlement funding required.');checkOwner(wrapper,o,repos);await o.generation.assertReleaseCurrent();return{state,source,funding};
}
function before(f){return{slot:f.slot,promotionSequence:f.policy.promotionSequence,policyFingerprint:f.policyFingerprint,proofs:data(f.proofs),agentSpent:String(f.policy.agentSpent[0]),withdrawnLamports:String(f.policy.withdrawnLamports[7]),paidLamports:String(f.policy.paidLamports[7]),agentCeiling:String(f.policy.agentTargets[0]),lastPromotionAt:String(f.policy.lastPromotionAt),rules:data(f.policy.rules),vault:String(f.vault)};}
function payable(intent,source,funding){
 assert(source.descriptor.sourceHash===intent.sourceHash&&source.descriptor.promotion.promotionReceiptHash===intent.promotionReceiptHash&&source.terms.promotionAgency.revision===intent.agencyRevision&&funding.policy.promotionRecipient===intent.promotionRecipient&&funding.policy.promotionSequence>=intent.sequence,'Retained paid billing lineage differs.');
 if(funding.policy.promotionSequence===intent.sequence)assert(BigInt(funding.agentRemaining[0])>=BigInt(intent.amountLamports),'Retained promotion original exceeds native remaining budget.');
}
function expandedText(post){const rows=post.entities?.urls||[];assert(typeof post.text==='string'&&Array.isArray(rows)&&rows.length<=16);const urls=new Map();for(const row of rows){assert(/^https:\/\/t\.co\/[A-Za-z0-9]+$/.test(row.url||'')&&typeof row.expanded_url==='string');const url=new URL(row.expanded_url);assert(url.protocol==='https:'&&!url.username&&!url.password&&!urls.has(row.url));urls.set(row.url,row.expanded_url);}return post.text.replace(/https:\/\/t\.co\/[A-Za-z0-9]+/g,url=>{assert(urls.has(url));return urls.get(url);});}
function deliveryOf(raw,intent){const row=data(exact(raw,['version','kind','preparationId','intentId','binding','eventHash','providerConfigHash','postId','deliveryHash','delivery','observedAt']));assert(row.version===1&&row.kind==='agency-promotion-billing-delivery-v1'&&row.intentId===intent.preparationId&&row.preparationId===hash({kind:row.kind,intentId:row.intentId})&&same(row.binding,intent.binding)&&row.eventHash===intent.eventHash&&row.providerConfigHash===intent.providerConfigHash&&u64(row.postId)&&BigInt(row.postId)>0&&hex(row.deliveryHash)&&Number.isSafeInteger(row.observedAt)&&row.observedAt>=Date.parse(intent.createdAt),'Retained provider original differs.');return row;}
function postOf(raw,intent){const row=data(exact(raw,['version','kind','preparationId','intentId','binding','eventHash','providerConfigHash','postId','outboxHash','createdAt']));assert(row.version===1&&row.kind==='agency-promotion-billing-post-v1'&&row.intentId===intent.preparationId&&row.preparationId===hash({kind:row.kind,intentId:row.intentId})&&same(row.binding,intent.binding)&&row.eventHash===intent.eventHash&&row.providerConfigHash===intent.providerConfigHash&&u64(row.postId)&&BigInt(row.postId)>0&&hex(row.outboxHash)&&Number.isSafeInteger(Date.parse(row.createdAt))&&new Date(row.createdAt).toISOString()===row.createdAt&&Date.parse(row.createdAt)>=Date.parse(intent.createdAt),'Retained first provider post differs.');return row;}
export function requireCustodyPromotionBillingSource(value,pins){const s=caps.get(value);assert(s,'Actual private promotion billing source required.');const p=exact(pins,['context','intentId','mint','sourceHash']);s.check();const actual=owner(p.context);assert(actual.context===s.actualContext&&actual.generation===s.generation&&actual.identity===s.identity&&p.intentId===s.facts.intent.preparationId&&p.mint===s.facts.intent.mint&&p.sourceHash===s.facts.intent.sourceHash&&(s.facts.recoveryOnly===true||Date.now()>=s.observedAt&&Date.now()-s.observedAt<=60000),'Billing source owner/original or observation freshness differs.');return structuredClone(s.facts);}
export async function loadCustodyPromotionBillingSource(options){
 const {context,intentId}=exact(options,['context','intentId']),o=owner(context),repos=repositories(o),config=await providerConfiguration(o),intent=intentOf(await readRow(repos,intentId),o);assert(intent.providerConfigHash===config.configHash,'Retained provider configuration incompatible; original retained.');
 const proven=await evidence(context,o,repos,intent.mint,intent.sourceHash);payable(intent,proven.source,proven.funding);assert.equal(await o.connection.getGenesisHash(),o.g.genesisHash);
 const readOutbox=async()=>{checkOwner(context,o,repos);const result=await repos.outbox.read({accountId:config.config.outboxAccount,eventId:intent.event.id}),snapshot=requireAgencyDeliveryOutboxSnapshot(result.receipt,repos.outbox);assert(snapshot.row?.status==='posted'&&allocationAuditHash(snapshot.row.event)===intent.eventHash&&u64(snapshot.row.result?.id)&&BigInt(snapshot.row.result.id)>0&&snapshot.row.result.url===`https://x.com/i/web/status/${snapshot.row.result.id}`,'Exact owned posted outbox required.');return{...snapshot,receipt:result.receipt};};
 const first=await readOutbox(),postId=first.row.result.id,postKind='agency-promotion-billing-post-v1',postPreparationId=hash({kind:postKind,intentId}),outboxHash=hash(first.row);
 // Bind the first actual owned outbox ID durably before credentials/network.
 // An unavailable provider or uncertain COMMIT must never open a second slot.
 const postCommit=await repos.preparations.transact({preparationId:postPreparationId,aliasKeys:[]},transition(({row,databaseNow})=>{checkOwner(context,o,repos);requireAgencyDeliveryOutboxSnapshot(first.receipt,repos.outbox);if(row){const prior=postOf(row,intent);assert(prior.postId===postId&&prior.outboxHash===outboxHash,'Retained first provider original cannot be replaced.');return{row:prior};}assert(Number.isSafeInteger(databaseNow)&&databaseNow>=Date.parse(intent.createdAt));return{row:{version:1,kind:postKind,preparationId:postPreparationId,intentId,binding:intent.binding,eventHash:intent.eventHash,providerConfigHash:intent.providerConfigHash,postId,outboxHash,createdAt:new Date(databaseNow).toISOString()}};})),postBound=postOf(requireCustodyPreparationCommit(postCommit.receipt,repos.preparations).row,intent);
 assert(postBound.postId===postId&&postBound.outboxHash===outboxHash,'Committed first provider original differs.');checkOwner(context,o,repos);
 const token=config.readAgencyDeliveryCredential(config.config),account=(await config.readAgencyProviderJSON({token,resource:'account'}))?.data;
 assert(account?.id===config.config.accountId&&typeof account.username==='string'&&account.username.toLowerCase()===config.config.handle.toLowerCase(),'Authenticated fixed provider account differs.');
 const post=(await config.readAgencyProviderJSON({token,resource:postId}))?.data;assert(post?.id===postId&&post.author_id===config.config.accountId,'Actual provider post/author differs.');
 const observedAt=Date.now(),delivery={id:post.id,authorId:post.author_id,text:expandedText(post),createdAt:post.created_at,verified:true},deliveryHash=requireExactAgencyPromotionDelivery(delivery,{postId,text:intent.event.text,createdAt:intent.createdAt,now:observedAt}).toString('hex'),after=await readOutbox();
 assert(after.row.result.id===postId&&after.databaseNow>=first.databaseNow&&config.readAgencyDeliveryCredential(config.config)===token&&allocationAuditHash((await providerConfiguration(o)).config)===intent.providerConfigHash,'Provider/outbox original changed during observation.');
 assert(same(intentOf(await readRow(repos,intentId),o),intent),'Retained billing intent changed.');const candidate={version:1,kind:'agency-promotion-billing-delivery-v1',preparationId:hash({kind:'agency-promotion-billing-delivery-v1',intentId}),intentId,binding:intent.binding,eventHash:intent.eventHash,providerConfigHash:intent.providerConfigHash,postId,deliveryHash,delivery,observedAt};
 const result=await repos.preparations.transact({preparationId:candidate.preparationId,aliasKeys:[]},transition(({row})=>{checkOwner(context,o,repos);if(row){const prior=deliveryOf(row,intent);assert(prior.postId===postId&&prior.deliveryHash===deliveryHash&&same(prior.delivery,delivery),'A different retained provider original cannot replace this intent.');return{row:prior};}return{row:candidate};})),saved=requireCustodyPreparationCommit(result.receipt,repos.preparations),retained=deliveryOf(saved.row,intent);
 assert(retained.postId===postId&&retained.deliveryHash===deliveryHash&&same(retained.delivery,delivery),'Committed provider original differs.');await o.generation.assertReleaseCurrent();assert.equal(await o.connection.getGenesisHash(),o.g.genesisHash);checkOwner(context,o,repos);
 const cap=Object.freeze({}),facts={intent,delivery:retained,source:proven.source,funding:before(proven.funding),recoveryOnly:false,financialAdmission:false,signingAllowed:false,transportAllowed:false};caps.set(cap,{actualContext:o.context,generation:o.generation,identity:o.identity,observedAt,facts,check(){checkOwner(context,o,repos);requireAgencyDeliveryOutboxSnapshot(after.receipt,repos.outbox);}});return cap;
}
// Original-only recovery uses historical immutable observations. It never
// refreshes provider evidence, binds another post, creates a row or quotes.
export async function recoverCustodyPromotionBillingSource(options){
 const {context,intentId}=exact(options,['context','intentId']),o=owner(context),repos=repositories(o),intent=intentOf(await readRow(repos,intentId),o),post=postOf(await readRow(repos,hash({kind:'agency-promotion-billing-post-v1',intentId})),intent),delivery=deliveryOf(await readRow(repos,hash({kind:'agency-promotion-billing-delivery-v1',intentId})),intent);
 assert(post.postId===delivery.postId&&post.providerConfigHash===delivery.providerConfigHash&&post.eventHash===delivery.eventHash&&requireExactAgencyPromotionDelivery(delivery.delivery,{postId:post.postId,text:intent.event.text,createdAt:intent.createdAt,now:delivery.observedAt}).toString('hex')===delivery.deliveryHash,'Exact retained historical provider original differs.');
 const proven=await evidence(context,o,repos,intent.mint,intent.sourceHash);payable(intent,proven.source,proven.funding);checkOwner(context,o,repos);
 const cap=Object.freeze({}),facts={intent,delivery,source:proven.source,funding:before(proven.funding),recoveryOnly:true,financialAdmission:false,signingAllowed:false,transportAllowed:false};caps.set(cap,{actualContext:o.context,generation:o.generation,identity:o.identity,facts,check(){checkOwner(context,o,repos);}});return cap;
}
export function createCustodyPromotionBillingSource(options){
 const {custodyResident}=exact(options,['custodyResident']),actual=requireDevnetGenerationCustodyResident(custodyResident),{store,generation,policy}=actual,{context:primary}=requireDevnetGenerationAdmission(generation),context={store,generation,policy,connection:primary.connection,identity:factory.requirePostgresStoreIdentity(store),binding:generation.publicDescriptor()},o=owner(context),repos=repositories(o);let stopped=false;const active=new Set();
 const check=()=>{assert(!stopped,'Promotion billing source stopped.');assert.equal(requireDevnetGenerationCustodyResident(custodyResident),actual);checkOwner(context,o,repos);};
 const run=work=>{const operation=trackProcessOperation('promotion-billing-source',async()=>{check();return work();});active.add(operation);void operation.then(()=>active.delete(operation),()=>active.delete(operation));return operation;};
 return Object.freeze({captureIntent(value){return run(async()=>{
  const {mint}=exact(value,['mint']);canonicalKey(mint);await custodyResident.assertCurrent();const config=await providerConfiguration(o),proven=await evidence(context,o,repos,mint),f=proven.funding,sequence=f.policy.promotionSequence;
  assert(Number.isSafeInteger(sequence)&&sequence>=0&&sequence<0xffffffff&&u64(f.agentRemaining[0])&&BigInt(f.agentRemaining[0])>0,'Native agent0 is not payable.');
  const id=hash({kind:'agency-promotion-billing-intent-v1',generationIdentityDigest:o.digests.generationIdentityDigest,mint,sequence}),prior=await readRow(repos,id);check();
  if(prior){const retained=intentOf(prior,o);assert(retained.providerConfigHash===config.configHash,'Retained provider configuration changed.');payable(retained,proven.source,f);return{intent:retained,financialAdmission:false,signingAllowed:false,transportAllowed:false};}
  // Conversion credits need their separate typed private funding lineage.
  // Later credits cannot replace or resize an already captured original.
  const credits=await readSolCreditLamportsV3(o.connection,o.g.deployment.programId,mint);check();assert(credits.length===8&&credits.every(n=>n===0n),'Native credit-funded promotion capture requires reviewed typed credit lineage.');
  const fundingBefore={...before(f),creditLamports:credits.map(String)};
  const result=await repos.preparations.transact({preparationId:id,aliasKeys:[`promotion-billing:v1:${o.digests.generationIdentityDigest}:${mint}:${sequence}`]},transition(({row,databaseNow})=>{
   check();if(row){const retained=intentOf(row,o);assert(retained.providerConfigHash===config.configHash,'Retained provider configuration changed.');payable(retained,proven.source,f);return{row:retained};}
   assert(Number.isSafeInteger(databaseNow)&&databaseNow>0&&BigInt(Math.floor(databaseNow/1000))>=f.policy.lastPromotionAt+BigInt(f.policy.lastPromotionAt>0n?f.policy.rules.promotionIntervalSeconds:0),'Native promotion cadence is not payable.');
   const createdAt=new Date(databaseNow).toISOString(),event=normalizeXPostEvent({...buildXPost('agency_promotion',{mint,name:f.launch.name,symbol:f.launch.symbol,agencyVersion:MARKETING_AGENCY_POLICY.version,agentId:'x-promotion',sequence,budgetLamports:f.agentRemaining[0],proofs:f.proofs},{cluster:'devnet',publicOrigin:config.config.publicOrigin}),id:`agency:${mint}:0:${sequence}`,occurredAt:createdAt});
   return{row:{version:1,kind:'agency-promotion-billing-intent-v1',preparationId:id,binding:binding(o),mint,sourceHash:proven.source.descriptor.sourceHash,promotionReceiptHash:proven.source.descriptor.promotion.promotionReceiptHash,sequence,amountLamports:f.agentRemaining[0],promotionRecipient:f.policy.promotionRecipient,agencyRevision:String(f.policy.configRevision),agencyFingerprint:f.policyFingerprint,fundingProofHash:hash(fundingBefore),fundingBefore,providerConfigHash:config.configHash,event,eventHash:allocationAuditHash(event),createdAt}};
  })),saved=requireCustodyPreparationCommit(result.receipt,repos.preparations),intent=intentOf(saved.row,o);payable(intent,proven.source,f);check();return{intent:structuredClone(intent),financialAdmission:false,signingAllowed:false,transportAllowed:false};
 });},loadDelivery(value){return run(async()=>{const {intentId}=exact(value,['intentId']),cap=await loadCustodyPromotionBillingSource({context,intentId});check();return cap;});},recover(value){return run(async()=>{const {intentId}=exact(value,['intentId']),row=await readRow(repos,intentId);check();if(!row)return{status:'absent',intentId,financialAdmission:false,signingAllowed:false,transportAllowed:false};const intent=intentOf(row,o),post=await readRow(repos,hash({kind:'agency-promotion-billing-post-v1',intentId})),delivery=await readRow(repos,hash({kind:'agency-promotion-billing-delivery-v1',intentId}));check();return{status:'original-only',intent,post:post?postOf(post,intent):null,delivery:delivery?deliveryOf(delivery,intent):null,financialAdmission:false,signingAllowed:false,transportAllowed:false};});},stop(){stopped=true;},async drain(){while(active.size)await Promise.allSettled([...active]);}});
}
