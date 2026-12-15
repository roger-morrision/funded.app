// Fixed optional app -> primary bridge. Public projections are data, never
// source/payment/signing authority; the primary independently admits each step.
import assert from 'node:assert/strict';
import {isDeepStrictEqual as same} from 'node:util';
import {createHash} from 'node:crypto';
import {PublicKey} from '@solana/web3.js';
import {TOKEN_PROGRAM_ID} from '@solana/spl-token';
import {requireDevnetGenerationAdmission} from './devnet-generation-admission.mjs';
import {requirePostgresStoreIdentity,requirePostgresStoreIsolation,assertPostgresStoreIsolationCurrent} from './postgres-store.mjs';
import {validateDevnetGenerationCustodyAPISelection} from './devnet-generation-policy.mjs';
import {readCustodyResidentToken} from './custody-resident-token.mjs';
import {launchServiceExact as exact} from './custody-launch-service-quote.mjs';
import {validateCustodyLaunchPromotionPolicy} from './custody-launch-promotion-policy.mjs';
import {canonicalLaunchPolicy} from '../launch-policy-auth.js';
import {buildFeeDistributionPolicy} from '../distribution-policy.js';
import {devnetLaunchMetadataUri} from '../devnet-metadata.js';
import {agencyProtocolSplit} from '../agency-mint-router-v3.js';
import {MARKETING_AGENCY_POLICY,newLaunchAgencySelection} from '../config/marketing-agency.js';
import {validateServiceFees} from '../service-fees.js';
import {decodeCustodyWire} from './custody-native-costs.mjs';
import {promotionLaunchConsentScope} from './custody-launch-promotion-consent.mjs';
import {requirePromotionLaunchAccess,consumePromotionLaunchHandoff} from './routes/custody-promotion-launch.mjs';
import {trackProcessOperation} from './process-lifecycle.mjs';

export const promotionLaunchActions=Object.freeze(['config','quote','construct','prepare','archive','consent','submit','recover','inspect','cancel-unprepared','setup']);
const fields={config:[],quote:['mint','tier'],construct:['mint','serviceQuoteId','promotionQuoteId','input','reviewedCost'],
 prepare:['mint','preparationId','serviceQuoteId','promotionQuoteId','transactionBase64','registration','lastValidBlockHeight'],
 archive:['mint','preparationId','walletTransactionBase64'],consent:['mint','preparationId','policySignature'],submit:['mint','preparationId'],recover:['mint','preparationId'],inspect:['mint'],'cancel-unprepared':['mint'],setup:['mint','preparationId']};
const hex=value=>typeof value==='string'&&/^[a-f0-9]{64}$/.test(value),uuid=value=>typeof value==='string'&&/^[a-f0-9]{8}-[a-f0-9]{4}-4[a-f0-9]{3}-[89ab][a-f0-9]{3}-[a-f0-9]{12}$/.test(value);
const key=value=>{assert(typeof value==='string'&&String(new PublicKey(value))===value&&value!==String(PublicKey.default),'Canonical promotion public key required.');return value;};
const units=value=>{assert(typeof value==='string'&&/^[1-9]\d{0,19}$/.test(value)&&BigInt(value)<=0xffffffffffffffffn,'Exact positive promotion units required.');return value;};
const solUnits=value=>{assert(typeof value==='string'&&/^(0|[1-9]\d{0,19})$/.test(value)&&BigInt(value)<=0xffffffffffffffffn,'Exact nonnegative SOL service units required.');return value;};
const serviceId=value=>assert(typeof value==='string'&&/^launch_service_\d+_[a-f0-9]{16}$/.test(value),'Exact service quote ID required.');
const promotionId=value=>assert(typeof value==='string'&&/^launch_tier_\d+_[a-f0-9]{16}$/.test(value),'Exact promotion quote ID required.');
function data(value){
 let nodes=0;const ancestors=new Set(),copy=(v,depth=0)=>{
  assert(++nodes<=4096&&depth<12,'Bounded promotion public data required.');
  if(v===null||typeof v==='boolean')return v;if(typeof v==='number'){assert(Number.isFinite(v));return v;}if(typeof v==='string'){assert(v.length<=16384);return v;}
  const array=Array.isArray(v);assert(v&&typeof v==='object'&&Object.getPrototypeOf(v)===(array?Array.prototype:Object.prototype)&&!ancestors.has(v),'Plain acyclic promotion public data required.');
  ancestors.add(v);const d=Object.getOwnPropertyDescriptors(v),names=Reflect.ownKeys(d);assert(names.length<=200);
  const item=n=>{assert(d[n]?.enumerable&&Object.hasOwn(d[n],'value'),'Promotion public data accessors refused.');return copy(d[n].value,depth+1);};
  const out=array?(assert(names.length===d.length.value+1),Array.from({length:d.length.value},(_,n)=>item(n))):Object.fromEntries(names.map(n=>{assert(typeof n==='string');return[n,item(n)];}));
  ancestors.delete(v);return Object.freeze(out);
 };const result=copy(value);assert(Buffer.byteLength(JSON.stringify(result))<=16384,'Promotion public body exceeds bound.');return result;
}
const registrationFields=['chain','cluster','mint','creatorWallet','communityAllocation','metadataUri','feeDistribution','pumpFeeRoute','marketingAgency','launchServiceFee','creatorLaunchBurn'];
function registration(value,mint){
 const r=exact(value,registrationFields),terms=canonicalLaunchPolicy(r);key(r.creatorWallet);
 assert(r.chain==='solana'&&r.cluster==='devnet'&&r.mint===mint&&terms.promotion&&['pro','premier'].includes(terms.promotion.tier)
  &&terms.solClaimPercent===0&&!terms.xUserId&&terms.developerLockSeconds===undefined&&!Object.hasOwn(r.pumpFeeRoute,'transaction'),'Exact unsigned promotion registration required.');
 exact(r.creatorLaunchBurn,['tier','amountTokens','fundedMint','quoteId']);promotionId(r.creatorLaunchBurn.quoteId);key(r.creatorLaunchBurn.fundedMint);
 assert(Number.isSafeInteger(r.creatorLaunchBurn.amountTokens)&&r.creatorLaunchBurn.amountTokens>0&&r.metadataUri===devnetLaunchMetadataUri(mint,'https://funded.vip'));
 exact(r.pumpFeeRoute,['scope','router','programId','initialAuthority','protocolSplit']);key(r.pumpFeeRoute.router);key(r.pumpFeeRoute.programId);key(r.pumpFeeRoute.initialAuthority);
 assert(r.pumpFeeRoute.scope==='per-mint-v3'&&same(r.pumpFeeRoute.protocolSplit,agencyProtocolSplit())&&same(r.marketingAgency,{version:MARKETING_AGENCY_POLICY.version,configRevision:r.marketingAgency.configRevision,selectedAgents:newLaunchAgencySelection({promotion:true})})
  &&typeof r.marketingAgency.configRevision==='string'&&/^[1-9]\d{0,19}$/.test(r.marketingAgency.configRevision)&&BigInt(r.marketingAgency.configRevision)<=0xffffffffffffffffn);
 const fee=exact(r.launchServiceFee,['quoteId','policyHash','amountLamports','recipient']);serviceId(fee.quoteId);assert(hex(fee.policyHash));solUnits(fee.amountLamports);key(fee.recipient);
 assert(same(r.feeDistribution,buildFeeDistributionPolicy({creatorWalletPercent:terms.creatorWalletPercent,holderAirdropPercent:terms.holderAirdropPercent,solClaimPercent:0,feeRouterAddress:terms.feeRouter},{fundedSplit:agencyProtocolSplit()})),'Exact public promotion distribution required.');return r;
}
export function promotionLaunchInput(action,value){
 assert(promotionLaunchActions.includes(action),'Fixed promotion launch action required.');const input=data(exact(value,fields[action]));
 if(action==='config')return input;key(input.mint);
 if(action==='quote')assert(['pro','premier'].includes(input.tier),'Explicit paid promotion tier required.');
 if(['submit','recover','archive','consent','setup'].includes(action))assert(hex(input.preparationId),'Exact wallet preparation ID required.');
 if(action==='archive')assert(decodeCustodyWire(input.walletTransactionBase64).signatures.length===2,'Exact two-wallet archival wire required.');
 if(action==='consent')assert(typeof input.policySignature==='string'&&/^[1-9A-HJ-NP-Za-km-z]{64,88}$/.test(input.policySignature),'Bounded creator policy signature required.');
 if(action==='construct'||action==='prepare'){
  serviceId(input.serviceQuoteId);promotionId(input.promotionQuoteId);
  if(action==='prepare'){
   assert(uuid(input.preparationId)&&Number.isSafeInteger(input.lastValidBlockHeight)&&input.lastValidBlockHeight>0,'Exact metadata preparation and lifetime required.');
   const r=registration(input.registration,input.mint),wire=decodeCustodyWire(input.transactionBase64);
   assert(!wire.signatures.length&&same(wire.requiredSigners,[r.creatorWallet,input.mint])&&r.creatorLaunchBurn.quoteId===input.promotionQuoteId&&r.launchServiceFee.quoteId===input.serviceQuoteId,'Exact unsigned promotion quote/message scope required.');
  }else{
   const launch=exact(input.input,['name','symbol','supply','decimals','communityAllocation','promotionTier','initialBuySol','feeShares']);
   assert(typeof launch.name==='string'&&launch.name.length<=64&&typeof launch.symbol==='string'&&launch.symbol.length<=16&&launch.supply===1000000000&&launch.decimals===6
    &&Number.isInteger(launch.communityAllocation)&&launch.communityAllocation>=3&&launch.communityAllocation<=50&&['pro','premier'].includes(launch.promotionTier)&&launch.initialBuySol===0,'Exact optional promotion construction required.');
   const shares=exact(launch.feeShares,['creatorWalletPercent','holderAirdropPercent','solClaimPercent']);assert(shares.solClaimPercent===0);buildFeeDistributionPolicy(shares,{fundedSplit:agencyProtocolSplit()});
   const cost=exact(input.reviewedCost,['buyMaximum','promotionBurnBaseUnits','serviceLamports']);units(cost.buyMaximum);units(cost.promotionBurnBaseUnits);solUnits(cost.serviceLamports);
  }
 }
 return input;
}
function publicService(value,input,g){
 const q=exact(value,['id','mint','payer','cluster','genesisHash','amountLamports','recipient','policyHash','createdAt','expiresAt']);
 serviceId(q.id);key(q.payer);key(q.recipient);solUnits(q.amountLamports);
 assert(q.mint===input.mint&&q.cluster==='devnet'&&q.genesisHash===g.genesisHash&&hex(q.policyHash));windowOf(q);return q;
}
function windowOf(q){const created=Date.parse(q.createdAt),expires=Date.parse(q.expiresAt);assert(Number.isSafeInteger(created)&&Number.isSafeInteger(expires)&&new Date(created).toISOString()===q.createdAt&&new Date(expires).toISOString()===q.expiresAt&&expires-created===600000,'Exact public quote window required.');}
function walletStatus(action,value,input){
 const prepared=value.status==='prepared'&&(action==='prepare'||action==='construct'),v=exact(value,['schemaVersion','kind','preparationId','messageHash','walletSigners','status','originalOnly','platformEconomicsApproved','financialAdmission',...(prepared?['unsignedTransactionBase64','economics']:[])]);
 assert(v.schemaVersion===1&&v.kind==='protected-v3-launch-wallet'&&hex(v.preparationId)&&hex(v.messageHash)&&v.originalOnly===true&&v.financialAdmission===false&&v.platformEconomicsApproved===false
  &&['prepared','wallet-archived','recovery-only'].includes(v.status)&&v.walletSigners?.length===2&&v.walletSigners[1]===input.mint);key(v.walletSigners[0]);
 if(action==='archive'){
  const wire=decodeCustodyWire(input.walletTransactionBase64);assert(v.preparationId===input.preparationId&&v.messageHash===wire.messageHash&&same(v.walletSigners,wire.requiredSigners),'Promotion archive acknowledgement differs from appended wire.');
 }
 if(prepared){const e=exact(v.economics,['creatorDebitLamports','networkFeeLamports','treasuryCreditLamports']);units(e.creatorDebitLamports);units(e.networkFeeLamports);solUnits(e.treasuryCreditLamports);assert(BigInt(e.creatorDebitLamports)>=BigInt(e.networkFeeLamports)+BigInt(e.treasuryCreditLamports));
  const wire=decodeCustodyWire(v.unsignedTransactionBase64);assert(!wire.signatures.length&&wire.messageHash===v.messageHash&&same(wire.requiredSigners,v.walletSigners));
  if(action==='prepare')assert(v.unsignedTransactionBase64===input.transactionBase64&&v.walletSigners[0]===input.registration.creatorWallet&&e.treasuryCreditLamports===input.registration.launchServiceFee.amountLamports);
 }return v;
}
function recovery(value,input){
 const v=exact(value,['mint','preparationId','messageHash','signature','status','originalOnly','financialAdmission']);
 assert(v.mint===input.mint&&v.preparationId===input.preparationId&&hex(v.preparationId)&&hex(v.messageHash)&&v.originalOnly===true&&v.financialAdmission===false
  &&['prepared','expired-unsigned','wallet-archived','submitted','uncertain','finalized','failed'].includes(v.status));
 assert(['prepared','expired-unsigned'].includes(v.status)?v.signature===null:typeof v.signature==='string'&&/^[1-9A-HJ-NP-Za-km-z]{64,88}$/.test(v.signature));return v;
}
function project(action,value,input,generation,g){
 const v=data(value);
 if(action==='config'){
  exact(v,['ready','cluster','paidPromotionLaunch','programId','initialAuthority','programDataSha256','generationAdmission','beneficiaryRoutingOnChainEnforced','atomicLaunchV1','protocolSplit','agency','reserve','serviceFees','promotionPolicy','promotionPins','financialAdmission','reasons']);
  const p=v.promotionPins;validateCustodyLaunchPromotionPolicy(v.promotionPolicy,p);
  assert(v.ready===true&&v.paidPromotionLaunch===true&&v.cluster==='devnet'&&v.programId===g.deployment.programId&&v.initialAuthority===g.deployment.authority&&v.programDataSha256===g.deployment.programDataSha256
   &&same(v.generationAdmission,generation.publicDescriptor())&&v.beneficiaryRoutingOnChainEnforced===true&&same(v.atomicLaunchV1,{enabled:false})&&v.financialAdmission===false&&same(v.reasons,[]));
  assert(p.generationId===g.generationId&&p.generationIdentityDigest===generation.publicDescriptor().generationIdentityDigest&&p.genesisHash===g.genesisHash&&p.programId===g.deployment.programId&&p.authority===g.deployment.authority&&p.programDataSha256===g.deployment.programDataSha256);
  assert(same(v.protocolSplit,agencyProtocolSplit())&&same(v.agency,{version:MARKETING_AGENCY_POLICY.version,configRevision:v.promotionPolicy.promotionAgency.revision,selectedAgents:newLaunchAgencySelection({promotion:true})}));
  assert(same(v.reserve,{authority:g.deployment.authority,programId:g.deployment.programId,lookupTable:key(v.reserve.lookupTable)}));
  const fees=exact(v.serviceFees,['policy','revision','hash','recipient']),policy=validateServiceFees(fees.policy);key(fees.recipient);
  assert(Number.isSafeInteger(fees.revision)&&fees.revision>=0&&same(fees.policy,policy)&&same(p.serviceFees,{policy,revision:fees.revision})&&fees.hash===createHash('sha256').update(JSON.stringify({policy,revision:fees.revision})).digest('hex'));return v;
 }
 if(action==='quote'){
  exact(v,['serviceQuote','promotionQuote','nativeQuote','financialAdmission']);assert(v.financialAdmission===false);
  const service=publicService(v.serviceQuote,input,g),q=exact(v.promotionQuote,['version','kind','id','cluster','genesisHash','tier','payer','mint','fundedMint','richAssetsRevision','configuredPool','market','pool','bondingCurve','amountTokens','usd','tokenPriceUsd','serviceFeeHash','promotionPolicySha256','createdAt','expiresAt']);
  promotionId(q.id);key(q.fundedMint);key(q.configuredPool);windowOf(q);
  assert(q.version===1&&q.kind==='paid-v3-launch-promotion-quote'&&q.cluster==='devnet'&&q.genesisHash===g.genesisHash&&q.mint===input.mint&&q.payer===service.payer&&q.tier===input.tier
   &&Number.isSafeInteger(q.amountTokens)&&q.amountTokens>0&&Number.isFinite(q.usd)&&q.usd>0&&Number.isFinite(q.tokenPriceUsd)&&q.tokenPriceUsd>0&&q.serviceFeeHash===service.policyHash&&hex(q.promotionPolicySha256));
  assert(typeof q.richAssetsRevision==='string'&&/^[1-9]\d{0,19}$/.test(q.richAssetsRevision)&&BigInt(q.richAssetsRevision)<=0xffffffffffffffffn);
  assert(q.market==='pump-curve'&&q.pool===null&&key(q.bondingCurve)||q.market==='pump-swap'&&key(q.pool)&&(q.bondingCurve===null||key(q.bondingCurve)),'Exact public promotion market references required.');
  const n=exact(v.nativeQuote,['slot','tokenProgram','tokenDecimals','burnBaseUnits','lookupAddress']);key(n.lookupAddress);units(n.burnBaseUnits);
  assert(Number.isSafeInteger(n.slot)&&n.slot>0&&n.tokenProgram===String(TOKEN_PROGRAM_ID)&&Number.isInteger(n.tokenDecimals)&&n.tokenDecimals>=0&&n.tokenDecimals<=18&&BigInt(n.burnBaseUnits)===BigInt(q.amountTokens)*10n**BigInt(n.tokenDecimals));return v;
 }
 if(action==='construct'){
  const {registration:r,lastValidBlockHeight,serviceQuoteId,promotionQuoteId,...status}=v;registration(r,input.mint);serviceId(serviceQuoteId);promotionId(promotionQuoteId);
  assert(serviceQuoteId===input.serviceQuoteId&&promotionQuoteId===input.promotionQuoteId&&r.launchServiceFee.quoteId===serviceQuoteId&&r.creatorLaunchBurn.quoteId===promotionQuoteId&&Number.isSafeInteger(lastValidBlockHeight)&&lastValidBlockHeight>0);
  const prepared=walletStatus(action,status,input);assert(prepared.status==='prepared'&&prepared.economics.treasuryCreditLamports===r.launchServiceFee.amountLamports);
  return{...prepared,registration:r,lastValidBlockHeight,serviceQuoteId,promotionQuoteId};
 }
 if(action==='prepare'||action==='archive')return walletStatus(action,v,input);
 if(action==='consent'){
  const saved=exact(v,['mint','preparationId','messageHash','consentId','originalOnly','financialAdmission']);
  assert(saved.mint===input.mint&&saved.preparationId===input.preparationId&&hex(saved.messageHash)&&saved.consentId===promotionLaunchConsentScope(input.preparationId).preparationId&&saved.originalOnly===true&&saved.financialAdmission===false);return saved;
 }
 if(action==='setup'){const s=exact(v,['mint','setupId','stage']);assert(s.mint===input.mint&&hex(s.setupId)&&s.stage==='native-created-setup-pending');return s;}
 if(action==='inspect'||action==='cancel-unprepared'){
  const {mint,creator,metadataPreparationId,...rest}=v;assert(mint===input.mint&&key(creator)&&uuid(metadataPreparationId));
  if(v.status==='unprepared'||v.status==='cancelled-unprepared'){exact(v,['mint','creator','metadataPreparationId','status','originalOnly','financialAdmission']);assert(v.originalOnly===true&&v.financialAdmission===false&&(action==='inspect'||v.status==='cancelled-unprepared'));return v;}
  assert(action==='inspect');const {registration:r,lastValidBlockHeight,transactionBase64,serviceQuoteId,...scope}=rest;
  registration(r,mint);serviceId(serviceQuoteId);assert(r.creatorWallet===creator&&r.launchServiceFee.quoteId===serviceQuoteId&&Number.isSafeInteger(lastValidBlockHeight)&&lastValidBlockHeight>0);
  const wire=decodeCustodyWire(transactionBase64);assert(!wire.signatures.length&&same(wire.requiredSigners,[creator,mint])&&wire.messageHash===scope.messageHash);
  return{...recovery({mint,...scope},{mint,preparationId:scope.preparationId}),creator,metadataPreparationId,registration:r,lastValidBlockHeight,transactionBase64,serviceQuoteId,promotionQuoteId:r.creatorLaunchBurn.quoteId};
 }
 return recovery(v,input);
}
export function postPromotionLaunch(options){
 return trackProcessOperation('promotion-launch-client',async()=>{
  const {generation,store,action,input:raw,access}=exact(options,['generation','store','action','input','access']),input=promotionLaunchInput(action,raw),actual=requireDevnetGenerationAdmission(generation),identity=requirePostgresStoreIdentity(store),{context,policy}=actual,{env}=context;
  const check=()=>{assert.equal(requireDevnetGenerationAdmission(generation),actual);assert.equal(requirePostgresStoreIdentity(store),identity);generation.assertStoreBindings({store});
   assert(policy.version===3&&policy.generation.cluster==='devnet'&&env.FUNDED_DEVNET_PROMOTION_LAUNCH_ENABLED==='true'&&!context.custodyBootstrap&&!context.residentBootstrap&&!context.priceBootstrap&&requirePostgresStoreIsolation(store).component==='app'&&validateDevnetGenerationCustodyAPISelection(env),'Actual selected optional promotion app reader required.');};
  check();const target=new URL(env.FUNDED_SIGNER_URL);assert(['http:','https:'].includes(target.protocol)&&target.pathname==='/'&&!target.username&&!target.password&&!target.search&&!target.hash,'Pinned private promotion endpoint required.');
  if(action!=='archive'){await generation.assertReleaseCurrent();await assertPostgresStoreIsolationCurrent(store);check();}
  // These bounded synchronous operations precede the final actual session read.
  const token=readCustodyResidentToken(env),body=JSON.stringify(input);assert(Buffer.byteLength(body)<=16384);check();
  if(action!=='archive'){
   const handoff=await requirePromotionLaunchAccess(access,{generation,store,action,input});
   consumePromotionLaunchHandoff(handoff,{generation,store,action,input});
  }
  const response=await fetch(new URL('/custody/promotion-launch/'+action,target),{method:'POST',redirect:'error',signal:AbortSignal.timeout(30000),
   headers:{authorization:'Bearer '+token,'content-type':'application/json'},body});
  if(!response.ok){await response.body?.cancel();throw Error('Private promotion launch requires original recovery.');}
  const chunks=[];let size=0;for await(const chunk of response.body){size+=chunk.byteLength;assert(size<=16384,'Private promotion response exceeds bound.');chunks.push(Buffer.from(chunk));}
  if(action!=='archive'){await generation.assertReleaseCurrent();await assertPostgresStoreIsolationCurrent(store);}check();
  return project(action,JSON.parse(new TextDecoder('utf8',{fatal:true}).decode(Buffer.concat(chunks))),input,generation,policy.generation);
 });
}
