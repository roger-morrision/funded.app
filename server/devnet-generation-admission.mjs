import assert from 'node:assert/strict';
import {PublicKey} from '@solana/web3.js';
import {configuredDevnetProgram} from '../configured-devnet-program.js';
import {deriveFeeRouter,verifyFeeRouterAccount} from '../fee-router.js';
import {agencyReleaseVerified} from './agency-release.mjs';
import {requireAutomaticRewardStoreIdentity} from './automatic-reward-store.mjs';
import {requirePostgresStoreIdentity} from './postgres-store.mjs';
import {originalProcessStore} from './process-store-ownership.mjs';
import {requireDevnetGenerationPolicy,validateDevnetGenerationSelection,assertDevnetGenerationEffectiveConfig,assertDevnetGenerationRuntimeMode,devnetGenerationDigest,devnetGenerationDigests} from './devnet-generation-policy.mjs';
import {verifyDevnetGenerationRegistryContext,admitDevnetGenerationRelease,assertDevnetGenerationReleaseCurrent} from './devnet-generation-registry.mjs';
import {createGenerationTradeFeeAdmission,requireGenerationTradeFeeInspection} from './devnet-generation-trade-fee.mjs';
import {createGenerationTradeQuoteProducer} from './devnet-generation-trade-quote.mjs';
import {createGenerationLaunchAdmission,requireGenerationLaunchInspection,requireGenerationPreparationInspection} from './devnet-generation-launch.mjs';
import {requireDevnetGenerationResidentBootstrap,assertDevnetGenerationResidentBootstrapCurrent} from './devnet-generation-resident.mjs';
import {requireDevnetGenerationCustodyBootstrap,assertDevnetGenerationCustodyBootstrapCurrent} from './devnet-generation-custody.mjs';
import {requireDevnetGenerationPriceBootstrap,assertDevnetGenerationPriceBootstrapCurrent} from './devnet-generation-price.mjs';
import {createGenerationCustodySourceAdmission,custodySourceData,snapshotCustodySourceRequest} from './devnet-generation-custody-source.mjs';
import {trackProcessOperation} from './process-lifecycle.mjs';
const owners=new WeakMap(),sourceIdentities=new WeakMap(),preparationIdentities=new WeakMap(),sourcePermits=new WeakMap(),registrationSetupPermits=new WeakMap();let current=null;
const unsupported=()=>{throw Object.assign(new Error('Devnet generation financial source/setup/router adapters remain unsupported; financial activation refused.'),{code:'DEVNET_GENERATION_ADAPTER_UNSUPPORTED',status:503});};
export function requireDevnetGenerationAdmission(value){const owned=owners.get(value);assert(owned,'Actual private Devnet generation admission required.');return owned;}
export function requireDevnetGenerationSourceIdentity(value){const owned=sourceIdentities.get(value);if(!owned)throw Object.assign(new Error('Actual native Devnet generation source identity required.'),{status:503,code:'DEVNET_GENERATION_SOURCE_IDENTITY_REQUIRED'});return owned.scope;}
export function requireDevnetGenerationLaunchPreparationIdentity(value){const scope=preparationIdentities.get(value);if(!scope)throw Object.assign(new Error('Actual native Devnet generation preparation identity required.'),{status:503,code:'DEVNET_GENERATION_PREPARATION_IDENTITY_REQUIRED'});return scope;}
export function requireDevnetGenerationSourcePermit(value){const owned=sourcePermits.get(value);if(!owned)throw Object.assign(new Error('Native Devnet generation financial source permit is unavailable.'),{status:503,code:'DEVNET_GENERATION_SOURCE_PERMIT_REQUIRED'});return owned;}
export async function assertDevnetGenerationSourcePermit(options){
 const descriptor=options&&typeof options==='object'?Object.getOwnPropertyDescriptor(options,'permit'):undefined,owned=requireDevnetGenerationSourcePermit(descriptor&&Object.hasOwn(descriptor,'value')?descriptor.value:undefined);
 const input=custodySourceData(options,['generation','permit'],['source','operation','family','intentId','intentHash','phase','messageHash','reservationId','quoteHash','signerPublicKey','wireHash','store','rewardStore','invocation','transport']);
 assert(input.generation===owned.generation,'Generation permit owner differs.');return input.generation.assertCurrent(input);
}
export function requireDevnetGenerationRegistrationSetupPermit(value){const owned=registrationSetupPermits.get(value);if(!owned)throw Object.assign(new Error('Native Devnet registration vault setup permit is unavailable.'),{status:503,code:'DEVNET_GENERATION_REGISTRATION_SETUP_PERMIT_REQUIRED'});return owned;}
export async function assertDevnetGenerationRegistrationSetupPermit(options){
 const owned=requireDevnetGenerationRegistrationSetupPermit(options?.permit);assert(options.generation===owned.generation,'Registration setup permit owner differs.');
 return options.generation.assertRegistrationSetupCurrent(options);
}
export const getDevnetGenerationAdmission=()=>current;
export function selectDevnetGenerationAdmission(generation,env=process.env){
 if(generation===undefined)generation=current;
 if(generation===null){if(current||validateDevnetGenerationSelection(env))throw Object.assign(new Error('Selected generation requires its actual initialized admission; active admission cannot be omitted.'),{status:503,code:'DEVNET_GENERATION_ADMISSION_REQUIRED'});return null;}
 requireDevnetGenerationAdmission(generation);return generation;
}
export async function verifyDevnetGenerationNativeContext({policy,connection,minContextSlot=0}){
 requireDevnetGenerationPolicy(policy);const g=policy.generation;
 assert(connection&&await connection.getGenesisHash()===g.genesisHash,'Generation native Devnet genesis differs.');
 const tip=await connection.getSlot('finalized');assert(Number.isSafeInteger(tip)&&tip>=g.baseline.slot,'Generation finalized tip is behind baseline.');
 const block=await connection.getBlock(g.baseline.slot,{commitment:'finalized',transactionDetails:'none',rewards:false});assert(block?.blockhash===g.baseline.blockhash,'Generation native baseline block hash differs.');
 const program=new PublicKey(g.deployment.programId),loader=new PublicKey('BPFLoaderUpgradeab1e11111111111111111111111'),data=PublicKey.findProgramAddressSync([program.toBuffer()],loader)[0],router=deriveFeeRouter(program);
 assert(Number.isSafeInteger(minContextSlot)&&minContextSlot>=0,'Generation native minimum context is invalid.');const requiredSlot=Math.max(tip,minContextSlot);
 const result=await connection.getMultipleAccountsInfoAndContext([program,data,router.address],{commitment:'finalized',minContextSlot:requiredSlot});
 assert(Number.isSafeInteger(result?.context?.slot)&&result.context.slot>=requiredSlot&&Array.isArray(result.value)&&result.value.length===3,'Generation native finalized account context invalid.');
 const [executable,programData,header]=result.value;
 assert(executable?.owner?.equals(loader)&&executable.executable===true&&Buffer.isBuffer(executable.data)&&executable.data.length===36&&executable.data.readUInt32LE(0)===2&&executable.data.subarray(4).equals(data.toBuffer()),'Generation native executable/loader identity invalid.');
 assert(programData?.owner?.equals(loader)&&programData.executable===false&&Buffer.isBuffer(programData.data)&&programData.data.length>=45&&programData.data.readUInt32LE(0)===3&&programData.data.readBigUInt64LE(4)<BigInt(result.context.slot),'Generation native ProgramData context invalid.');
 const sha256=devnetGenerationDigest(programData.data),reviewed=configuredDevnetProgram('devnet',program);
 assert(reviewed&&programData.data[12]===1&&programData.data.subarray(13,45).equals(new PublicKey(reviewed.upgradeAuthority).toBuffer())&&agencyReleaseVerified({account:executable,programData,programDataAddress:String(data),sha256},program,g.deployment.programDataSha256,{cluster:'devnet'}),'Generation native reviewed program/full ProgramData hash differs.');
 assert(header?.executable===false&&Buffer.isBuffer(header.data),'Generation native router account must be nonexecutable.');
 const global=await verifyFeeRouterAccount({connection:{getAccountInfo:async()=>header},programId:program,commitment:'finalized'});
 assert(global.verified&&String(global.authority)===g.deployment.authority,'Generation native router authority/layout differs.');
 return Object.freeze({slot:result.context.slot,baselineSlot:g.baseline.slot,programDataSha256:sha256,programDataAddress:String(data)});
}
export async function initializeDevnetGeneration({policy=null,env=process.env,store,rewardStore,connection}={}){
 if(!policy){
  assert(!validateDevnetGenerationSelection(env),'Selected generation requires its actual loaded policy before store access.');
  const state=typeof store?.read==='function'?await store.read():{};
  const file=rewardStore?await rewardStore.read():{};
  assert(!Object.keys(state.devnetGenerations||{}).length&&!file.devnetGeneration,'Generation-marked store requires its policy; inactive downgrade refused.');return null;
 }
 requireDevnetGenerationPolicy(policy);assertDevnetGenerationRuntimeMode({env});assertDevnetGenerationEffectiveConfig(policy,env);
 requirePostgresStoreIdentity(store);requireAutomaticRewardStoreIdentity(rewardStore);
 const context=await verifyDevnetGenerationRegistryContext({policy,store,rewardStore,connection,env});await assertDevnetGenerationReleaseCurrent(context);
 return createAdmission(context);
}
export async function initializeDevnetGenerationResidentOwner(options={}){
 requireDevnetGenerationResidentBootstrap(options.residentBootstrap);const {policy,env,residentBootstrap}=options;assertDevnetGenerationResidentBootstrapCurrent(residentBootstrap,{policy,env});
 const store=options.store,rewardStore=options.rewardStore;requirePostgresStoreIdentity(store);requireAutomaticRewardStoreIdentity(rewardStore);
 const context=await verifyDevnetGenerationRegistryContext({policy,store,rewardStore,connection:options.connection,env,residentBootstrap});await assertDevnetGenerationReleaseCurrent(context);return createAdmission(context);
}
export async function initializeDevnetGenerationCustodyOwner({custodyBootstrap,store,rewardStore,connection}){const saved=requireDevnetGenerationCustodyBootstrap(custodyBootstrap),{policy,env}=saved;assertDevnetGenerationCustodyBootstrapCurrent(custodyBootstrap,{policy,env});assert(saved.rewardStore===rewardStore&&saved.connection===connection,'Custody actual FILE/native connection differs.');const context=await verifyDevnetGenerationRegistryContext({policy,env,store,rewardStore,connection,custodyBootstrap});await assertDevnetGenerationReleaseCurrent(context);return createAdmission(context);}
export async function initializeDevnetGenerationPriceOwner({priceBootstrap,store,rewardStore,connection}){const saved=requireDevnetGenerationPriceBootstrap(priceBootstrap),{policy,env}=saved;assertDevnetGenerationPriceBootstrapCurrent(priceBootstrap,{policy,env});assert(saved.rewardStore===rewardStore&&saved.connection===connection,'PRICE actual FILE/native connection differs.');const context=await verifyDevnetGenerationRegistryContext({policy,env,store,rewardStore,connection,priceBootstrap});await assertDevnetGenerationReleaseCurrent(context);return createAdmission(context);}
function createAdmission(context){
 const {policy,store,rewardStore}=context;
 const source=context.custodyBootstrap&&!context.priceBootstrap&&!context.residentBootstrap?createGenerationCustodySourceAdmission({context}):null;
 const trade=createGenerationTradeFeeAdmission({context}),quotes=createGenerationTradeQuoteProducer({context}),launch=createGenerationLaunchAdmission({context}),digests=devnetGenerationDigests(policy),admission=Object.freeze({
  async inspectSource(request){
   const isTrade=request?.source?.kind==='app-trade-fee';
   const result=await (isTrade?trade:launch).inspectSource(request);(isTrade?requireGenerationTradeFeeInspection:requireGenerationLaunchInspection)(result,context);
   const scope=Object.freeze({generation:admission,source:result.key,sourceHash:result.sourceHash,generationIdentityDigest:result.binding.generationIdentityDigest,nativeSignature:result.native.signature,nativeSlot:result.native.slot});
   sourceIdentities.set(result,Object.freeze({context,scope}));return result;
  },requireSource(request){
   if(!source)return unsupported();const input=snapshotCustodySourceRequest(request);
   return trackProcessOperation('generation-source-permit',async()=>{const proof=await source.issue({generation:admission,request:input}),permit=Object.freeze({});sourcePermits.set(permit,Object.freeze({generation:admission,proof,request:input}));return permit;});
  },assertCurrent(options){
   if(!source)return unsupported();const input=custodySourceData(options,['generation','permit','store','rewardStore'],['source','operation','family','intentId','intentHash','phase','messageHash','reservationId','quoteHash','signerPublicKey','wireHash','invocation','transport']),{generation,permit,store:actual,rewardStore:file,invocation,transport,...request}=input,saved=requireDevnetGenerationSourcePermit(permit);
   assert(generation===admission&&saved.generation===admission&&originalProcessStore(actual)===originalProcessStore(store)&&file===rewardStore,'Custody source permit generation/store owner differs.');
   return source.revalidate({generation:admission,proof:saved.proof,request,...(Object.hasOwn(input,'invocation')?{invocation}:{}),...(Object.hasOwn(input,'transport')?{transport}:{})});
  },
  filterLaunchRows:launch.filterLaunchRows,prepareLaunch:launch.prepareLaunch,async inspectLaunchPreparation(request){const result=await launch.inspectLaunchPreparation(request);requireGenerationPreparationInspection(result,context);preparationIdentities.set(result,Object.freeze({generation:admission,preparation:result}));return result;},requireRouterInitialization:unsupported,
  verifyNativeCreation:launch.verifyNativeCreation,verifyRegistrationPolicy:launch.verifyRegistrationPolicy,requireRegistrationSetup:unsupported,assertRegistrationSetupCurrent:unsupported,bindRegisteredSource:launch.bindRegisteredSource,
  prepareTradeFeeQuote:quotes.prepareTradeFeeQuote,bindTradeFeeSource:trade.bindTradeFeeSource,verifyTradeFeeSource:trade.verifyTradeFeeSource,tradeQuoteBinding:trade.tradeQuoteBinding,captureQuoteBinding:trade.tradeQuoteBinding,assertQuoteBinding:trade.assertQuoteBinding,filterTradeQuotes:trade.filterTradeQuotes,requireTradeFeeSource:unsupported,
  assertStoreBindings({store:actual,rewardStore:file}={}){
   const pg=requirePostgresStoreIdentity(store),reward=requireAutomaticRewardStoreIdentity(rewardStore),base=originalProcessStore(actual);let actualIdentity;
   try{actualIdentity=requirePostgresStoreIdentity(base);}catch{actualIdentity=requireAutomaticRewardStoreIdentity(base);}
   assert((actualIdentity===pg||actualIdentity===reward)&&(!file||requireAutomaticRewardStoreIdentity(originalProcessStore(file))===reward),'Generation actual execution store differs.');
  },
  assertReleaseCurrent:()=>assertDevnetGenerationReleaseCurrent(context),
  publicDescriptor:()=>Object.freeze({version:1,cluster:'devnet',generationId:policy.generation.generationId,...digests,baselineSlot:policy.generation.baseline.slot,sourceAdmission:'unsupported',financialAdmission:false,transportAllowed:false})
 });owners.set(admission,Object.freeze({context,policy,store,rewardStore}));if(!context.residentBootstrap&&!context.custodyBootstrap&&!context.priceBootstrap)current=admission;return admission;
}
function requireSelected(generation){if(generation===null||generation===undefined){assert(!current,'Active generation dependency cannot be omitted.');return null;}requireDevnetGenerationAdmission(generation);return generation;}
export async function assertGenerationLaunchSource({generation,...request}){const selected=requireSelected(generation);return selected?selected.requireSource({source:{kind:request.expectedKind||'protected-v3-launch',mint:request.mint},operation:request.operation}):null;}
export async function assertGenerationTradeFeeSource({generation,...request}){const selected=requireSelected(generation);return selected?selected.requireSource({source:{kind:'app-trade-fee',quoteId:request.quoteId,signature:request.signature},operation:request.operation,level:request.level,recipient:request.recipient}):null;}
