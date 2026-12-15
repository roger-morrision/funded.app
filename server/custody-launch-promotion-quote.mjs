// Actual primary-owned quote producer only. No caller readers, clocks, price
// overrides, policy callbacks, keys, signing or transport. Factory/SQL wiring
// is deliberately separate; returned JSON never substitutes for its receipt.
import assert from 'node:assert/strict';
import {createHash,randomBytes} from 'node:crypto';
import {isDeepStrictEqual as same} from 'node:util';
import {PublicKey,AddressLookupTableAccount,AddressLookupTableProgram} from '@solana/web3.js';
import {TOKEN_PROGRAM_ID,NATIVE_MINT,unpackMint,unpackAccount,getAssociatedTokenAddressSync} from '@solana/spl-token';
import {PUMP_SDK,PUMP_PROGRAM_ID,bondingCurvePda} from '@pump-fun/pump-sdk';
import {PUMP_AMM_SDK,PUMP_AMM_PROGRAM_ID,canonicalPumpPoolPda} from '@pump-fun/pump-swap-sdk';
import {richAssetsAddress,decodeRichAssets} from '../rich-assets.js';
import {fetchRichMarketSnapshot} from '../rich-market.js';
import {deriveAgencyConfigV3,decodeAgencyConfigV3,agencyProtocolSplit} from '../agency-mint-router-v3.js';
import {MARKETING_AGENCY_POLICY} from '../config/marketing-agency.js';
import {launchTierAmounts} from '../launch-tier-quote.js';
import {loadBuybackAssets} from './buyback-assets.mjs';
import {createSolUsdQuoteReader} from './price-quote.mjs';
import {allocationAuditHash as hash} from './allocation-audit-hash.mjs';
import {launchServiceExact as exact,readCustodyPolicyFile,readCustodyLaunchServicePolicy} from './custody-launch-service-quote.mjs';
import {promotionLaunchPolicyReferences,validateCustodyLaunchPromotionPolicy,validateCustodyLaunchPromotionTerms} from './custody-launch-promotion-policy.mjs';
import {requireDevnetGenerationCustodyResident} from './devnet-generation-custody.mjs';
import {requireDevnetGenerationAdmission,verifyDevnetGenerationNativeContext} from './devnet-generation-admission.mjs';
import {requireMutableDevnetGenerationContext} from './devnet-generation-registry.mjs';
import {devnetGenerationDigests} from './devnet-generation-policy.mjs';
import {requireLaunchPromotionQuoteSnapshot} from './postgres/launch-promotion-quotes.mjs';
import * as factory from './postgres-store.mjs';
import {trackProcessOperation} from './process-lifecycle.mjs';

const mutations=new WeakSet(),digest=bytes=>createHash('sha256').update(bytes).digest('hex');
const key=value=>{assert(typeof value==='string'&&String(new PublicKey(value))===value&&value!==String(PublicKey.default),'Canonical private promotion key required.');return new PublicKey(value);};
const denied=()=>Object.assign(Error('Optional private promotion launch quotes are disabled.'),{code:'CUSTODY_PROMOTION_QUOTES_DISABLED',status:503});
export function requireLaunchPromotionQuoteMutation(work){assert(mutations.has(work),'Actual private promotion quote producer transition required.');return'issue-private-launch-promotion-quote';}
function references(env){
 // Actual context environments have a null prototype. Project only these own
 // data descriptors; the pure selection validator accepts ordinary plain data.
 const names=['SOLANA_CLUSTER','VITE_SOLANA_CLUSTER','FUNDED_DEVNET_PROMOTION_LAUNCH_ENABLED','FUNDED_LAUNCH_PROMOTION_POLICY_FILE','FUNDED_LAUNCH_PROMOTION_POLICY_SHA256'];
 const d=Object.getOwnPropertyDescriptors(env),projected={};
 for(const name of names)if(d[name]){assert(d[name].enumerable&&Object.hasOwn(d[name],'value'),'Promotion context reference data required.');projected[name]=d[name].value;}
 return promotionLaunchPolicyReferences(projected);
}
function termsFor(quote,policy){return {mint:quote.mint,creatorWallet:quote.payer,cluster:'devnet',feeRouterProgramId:policy.programId,
 feeRouterInitialAuthority:policy.authority,protocolSplit:agencyProtocolSplit(policy.promotionAgency.protocolUnits),
 marketingAgency:{version:MARKETING_AGENCY_POLICY.version,configRevision:policy.promotionAgency.revision,selectedAgents:policy.promotionAgency.selectedAgents},
 promotion:{tier:quote.tier,amountTokens:quote.amountTokens,fundedMint:quote.fundedMint,quoteId:quote.id}};}
function assetShape(assets){return Object.fromEntries(['mint','pool','tokenProgram','revision','venue','authority','pendingAuthority'].map(name=>[name,String(assets[name])]));}
function nativeAccount(account,owner,message){assert(account&&String(account.owner)===String(owner)&&account.executable===false&&Buffer.isBuffer(account.data),message);return account;}
function tokenAccount(address,info,mint,owner){nativeAccount(info,TOKEN_PROGRAM_ID,'Legacy SPL promotion token account required.');const value=unpackAccount(address,info,TOKEN_PROGRAM_ID);
 assert(value.isInitialized&&!value.isFrozen&&value.mint.equals(mint)&&value.owner.equals(owner),'Promotion token mint/owner/state differs.');return value;}

export function createCustodyLaunchPromotionQuoteProducer(options){
 const {custodyResident}=exact(options,['custodyResident']),actual=requireDevnetGenerationCustodyResident(custodyResident),{store,generation,rewardStore}=actual;
 const {context}=requireDevnetGenerationAdmission(generation),selected=references(context.env);if(!selected.enabled)throw denied();
 requireMutableDevnetGenerationContext(context);
 assert(typeof factory.requireOwnedLaunchPromotionQuoteRepository==='function','Actual private promotion quote repository wiring unavailable.');
 const repository=factory.requireOwnedLaunchPromotionQuoteRepository(store),base=readCustodyLaunchServicePolicy(context),policy=readCustodyPolicyFile(selected.policyFile,selected.policySha256);
 const g=context.policy.generation,d=devnetGenerationDigests(context.policy),binding={generationId:g.generationId,generationIdentityDigest:d.generationIdentityDigest,
  genesisHash:g.genesisHash,programId:g.deployment.programId,programDataSha256:g.deployment.programDataSha256,authority:g.deployment.authority,runtimeReleaseDigest:d.runtimeReleaseDigest};
 const lookupAddress=String(key(context.env.FUNDED_LAUNCH_RESERVE_LOOKUP_TABLE)),readSolUsd=createSolUsdQuoteReader();
 let stopped=false;const active=new Set();
 const check=()=>{
  assert(!stopped,'Promotion quote producer stopped.');assert.equal(requireDevnetGenerationCustodyResident(custodyResident),actual);
  assert.equal(requireDevnetGenerationAdmission(generation).context,context);requireMutableDevnetGenerationContext(context);
  assert(same(references(context.env),selected)&&selected.enabled,'Promotion launch selection changed.');
  assert.equal(factory.requireOwnedLaunchPromotionQuoteRepository(store),repository);generation.assertStoreBindings({store,rewardStore});
  assert(same(readCustodyLaunchServicePolicy(context),base)&&same(readCustodyPolicyFile(selected.policyFile,selected.policySha256),policy),'Captured promotion/base launch policy changed.');
  assert.equal(context.env.FUNDED_LAUNCH_RESERVE_LOOKUP_TABLE,lookupAddress,'Promotion lookup pin changed.');
 };
 const after=async work=>{const result=await work;check();return result;};
 const current=async()=>{check();await after(custodyResident.assertCurrent());};
 const run=work=>{const operation=trackProcessOperation('launch-promotion-quote-producer',async()=>{check();return work();});active.add(operation);void operation.then(()=>active.delete(operation),()=>active.delete(operation));return operation;};
 function pins(assets,agency){return {generationId:binding.generationId,generationIdentityDigest:binding.generationIdentityDigest,genesisHash:binding.genesisHash,
  programId:binding.programId,programDataSha256:binding.programDataSha256,authority:binding.authority,baseLaunchServicePolicySha256:base.servicePolicySha256,
  fundedMint:String(assets.mint),configuredPool:String(assets.pool),richAssetsRevision:assets.revision,promotionPolicySha256:selected.policySha256,
  serviceFees:base.serviceFees,agency:{revision:agency.revision,promotionRecipient:agency.promotionRecipient,protocolUnits:agency.protocolUnits,
   rules:{marketCapUsd:agency.rules.marketCapUsd,communityWindowSeconds:agency.rules.communityWindowSeconds,promotionIntervalSeconds:agency.rules.promotionIntervalSeconds}}};}
 async function assetsAndAgency(){
  await current();const assets=await after(loadBuybackAssets(context.connection,'devnet',binding.programId));
  assert(String(assets.tokenProgram)===String(TOKEN_PROGRAM_ID),'Token2022 RICH promotion quotes are unsupported.');
  const account=await after(context.connection.getAccountInfo(deriveAgencyConfigV3(binding.programId).address,'finalized')),
   agency=decodeAgencyConfigV3(account,binding.programId);assert(agency.rules.source==='on-chain-snapshot','Current native promotion agency rules required.');
  validateCustodyLaunchPromotionPolicy(policy,pins(assets,agency));return {assets,agency};
 }
 const scope=(input,quoteId=null)=>({binding,...input,quoteId});
 async function retained(input,quoteId=null){
  await current();const saved=requireLaunchPromotionQuoteSnapshot((await after(repository.read(scope(input,quoteId)))).receipt,repository);
  if(!saved.row)return saved;
  const row=saved.row;
  assert(same(row.binding,binding)&&same(row.serviceFees,base.serviceFees)&&same(row.promotionPolicy,policy)
   &&row.baseLaunchServicePolicySha256===base.servicePolicySha256,'Retained promotion quote current policy/release differs; original retained.');
  const {assets,agency}=await assetsAndAgency();
  // Native/current-policy awaits cannot extend the quote. Obtain the actual
  // SQL clock again, then perform only synchronous checks before returning.
  const latest=requireLaunchPromotionQuoteSnapshot((await after(repository.read(scope(input,quoteId)))).receipt,repository);
  assert(same(latest.row,row),'Retained private promotion quote changed across current native checks.');
  validateCustodyLaunchPromotionTerms({terms:termsFor(row.quote,policy),policy,pins:pins(assets,agency),quote:row.quote,now:latest.databaseNow});
  // Expired or changed originals are never deleted, repriced or refreshed.
  assert(Date.parse(row.quote.expiresAt)>latest.databaseNow,'Private promotion quote expired; original retained for dedicated recovery.');return latest;
 }
 async function observe(input){
  const connection=context.connection,{assets,agency}=await assetsAndAgency(),mint=key(String(assets.mint)),payer=key(input.payer),program=key(binding.programId);
  const native=await after(verifyDevnetGenerationNativeContext({policy:context.policy,connection}));
  const [observation,sol]=await Promise.all([after(fetchRichMarketSnapshot({connection,mint,poolAddress:assets.pool,cluster:'devnet'})),after(readSolUsd())]);
  assert(sol?.source==='coingecko'&&typeof sol.priceUsd==='number'&&Number.isFinite(sol.priceUsd)&&sol.priceUsd>0,'Captured independently fetched SOL/USD reference required.');
  const curveKey=bondingCurvePda(mint),pool=canonicalPumpPoolPda(mint,NATIVE_MINT),baseAta=getAssociatedTokenAddressSync(mint,pool,true,TOKEN_PROGRAM_ID),quoteAta=getAssociatedTokenAddressSync(NATIVE_MINT,pool,true,TOKEN_PROGRAM_ID),payerAta=getAssociatedTokenAddressSync(mint,payer,false,TOKEN_PROGRAM_ID);
  const addresses=[mint,curveKey,pool,baseAta,quoteAta,richAssetsAddress(program),richAssetsAddress(program,assets.revision),deriveAgencyConfigV3(program).address,payerAta,key(lookupAddress)];
  const bank=await after(connection.getMultipleAccountsInfoAndContext(addresses,{commitment:'finalized',minContextSlot:native.slot}));
  assert(Number.isSafeInteger(bank?.context?.slot)&&bank.context.slot>=native.slot&&bank.value?.length===addresses.length,'Coherent finalized promotion bank required.');
  const [mintInfo,curveInfo,poolInfo,baseInfo,quoteInfo,currentAssets,revisionAssets,agencyInfo,payerInfo,lookupInfo]=bank.value;
  const rich=unpackMint(mint,nativeAccount(mintInfo,TOKEN_PROGRAM_ID,'Legacy SPL finalized RICH mint required.'),TOKEN_PROGRAM_ID);
  assert(rich.isInitialized&&Number.isInteger(rich.decimals)&&rich.decimals>=0&&rich.decimals<=18,'Initialized RICH decimals required.');
  for(const [info,revision]of [[currentAssets,null],[revisionAssets,assets.revision]])assert(same(assetShape(decodeRichAssets(info,{programId:program,revision})),assetShape(assets)),'Current/historical native RICH revision changed.');
  const actualAgency=decodeAgencyConfigV3(agencyInfo,program);assert(same(actualAgency,agency),'Native promotion agency configuration changed.');
  nativeAccount(lookupInfo,AddressLookupTableProgram.programId,'Actual promotion lookup table owner required.');
  const lookup=new AddressLookupTableAccount({key:key(lookupAddress),state:AddressLookupTableAccount.deserialize(lookupInfo.data)});
  assert(lookup.isActive()&&lookup.state.lastExtendedSlot<bank.context.slot,'Active mature promotion lookup table required.');
  let baseReserve,quoteReserve,virtualQuoteReserve='0',spotPriceSol,market,poolAddress,bondingCurve;
  if(observation.market==='pump-curve'){
   nativeAccount(curveInfo,PUMP_PROGRAM_ID,'Finalized RICH Pump curve required.');const curve=PUMP_SDK.decodeBondingCurveNullable(curveInfo);
   assert(curve&&curve.complete===false&&(curve.quoteMint.equals(NATIVE_MINT)||curve.quoteMint.equals(PublicKey.default))&&BigInt(curve.realTokenReserves.toString())>0n,'Current SOL RICH curve liquidity required.');
   baseReserve=curve.virtualTokenReserves.toString();quoteReserve=curve.virtualQuoteReserves.toString();
   market='pump-curve';poolAddress=null;bondingCurve=String(curveKey);
   spotPriceSol=Number(quoteReserve)/1e9/(Number(baseReserve)/10**rich.decimals);
  }else{
   assert(observation.market==='pump-swap'&&String(assets.pool)===String(pool),'Canonical configured SOL AMM required.');
   nativeAccount(poolInfo,PUMP_AMM_PROGRAM_ID,'Finalized canonical RICH pool required.');const layout=PUMP_AMM_SDK.decodePool(poolInfo);
   assert(layout.baseMint.equals(mint)&&layout.quoteMint.equals(NATIVE_MINT)&&layout.poolBaseTokenAccount.equals(baseAta)&&layout.poolQuoteTokenAccount.equals(quoteAta),'Finalized canonical RICH pool custody differs.');
   const baseToken=tokenAccount(baseAta,baseInfo,mint,pool),quoteToken=tokenAccount(quoteAta,quoteInfo,NATIVE_MINT,pool);
   assert(baseToken.amount>0n&&quoteToken.amount>0n,'Positive finalized RICH pool reserves required.');
   if(curveInfo){nativeAccount(curveInfo,PUMP_PROGRAM_ID,'Finalized completed RICH curve owner differs.');assert(PUMP_SDK.decodeBondingCurveNullable(curveInfo)?.complete===true,'RICH market route changed.');}
   baseReserve=String(baseToken.amount);quoteReserve=String(quoteToken.amount);virtualQuoteReserve=layout.virtualQuoteReserves.toString();
   market='pump-swap';poolAddress=String(pool);bondingCurve=curveInfo?String(curveKey):null;
   spotPriceSol=(Number(quoteReserve)/1e9+Number(virtualQuoteReserve)/1e9)/(Number(baseReserve)/10**rich.decimals);
  }
  assert(Number.isFinite(spotPriceSol)&&spotPriceSol>0,'Positive finalized RICH price required.');
  const tokenPriceUsd=spotPriceSol*sol.priceUsd,amountTokens=launchTierAmounts(tokenPriceUsd,base.serviceFees.policy)[input.tier],burnBaseUnits=BigInt(amountTokens)*10n**BigInt(rich.decimals);
  assert(burnBaseUnits>0n&&burnBaseUnits<=0xffffffffffffffffn,'Promotion burn exceeds exact native u64.');
  const payerToken=tokenAccount(payerAta,payerInfo,mint,payer);assert(payerToken.amount>=burnBaseUnits,'Payer canonical RICH balance cannot cover the fixed promotion burn.');
  const blockTime=await after(connection.getBlockTime(bank.context.slot));assert(Number.isSafeInteger(blockTime)&&blockTime>0,'Finalized promotion bank time required.');
  const latest=await assetsAndAgency();assert(same(assetShape(latest.assets),assetShape(assets))&&same(latest.agency,actualAgency),'Promotion native asset/agency pins changed.');
  await after(verifyDevnetGenerationNativeContext({policy:context.policy,connection,minContextSlot:bank.context.slot}));await current();
  const evidence={slot:bank.context.slot,blockTime,commitment:'finalized',solUsd:sol,finalizedMarket:{market,pool:poolAddress,bondingCurve,baseReserve,quoteReserve,virtualQuoteReserve,spotPriceSol},
   routingObservation:{market:observation.market,pool:observation.pool,bondingCurve:observation.bondingCurve,slot:observation.slot,authoritativePrice:false},
   accounts:addresses.map((address,index)=>({address:String(address),sha256:bank.value[index]?digest(bank.value[index].data):null})),payerTokenBalance:String(payerToken.amount)};
  return {assets,agency:actualAgency,market,pool:poolAddress,bondingCurve,tokenPriceUsd,amountTokens,
   nativeQuote:{slot:bank.context.slot,tokenProgram:String(TOKEN_PROGRAM_ID),tokenDecimals:rich.decimals,burnBaseUnits:String(burnBaseUnits),lookupAddress},pricingEvidence:{...evidence,hash:hash(evidence)}};
 }
 const inputOf=value=>{const input=exact(value,['mint','payer','tier']);key(input.mint);const payer=key(input.payer);assert(PublicKey.isOnCurve(payer.toBytes())&&['pro','premier'].includes(input.tier),'Canonical creator and paid tier required.');assert.notEqual(input.mint,policy.fundedMint);return input;};
 return Object.freeze({issue:value=>run(async()=>{
  const input=inputOf(value),prior=await retained(input);if(prior.row)return structuredClone(prior.row);
  const facts=await observe(input),nonce=randomBytes(8).toString('hex'),work=({databaseNow,quoteId})=>{
   const priceAt=Date.parse(facts.pricingEvidence.solUsd.fetchedAt),age=databaseNow-facts.pricingEvidence.blockTime*1000;
   assert(Number.isSafeInteger(priceAt)&&databaseNow>=priceAt&&databaseNow-priceAt<=120000&&age>=0&&age<=MARKETING_AGENCY_POLICY.maxObservationAgeMs,'Promotion native/SOL price evidence expired before SQL quote capture.');
   const q={version:1,kind:'paid-v3-launch-promotion-quote',id:quoteId,cluster:'devnet',genesisHash:binding.genesisHash,...input,
    fundedMint:String(facts.assets.mint),richAssetsRevision:facts.assets.revision,configuredPool:String(facts.assets.pool),market:facts.market,pool:facts.pool,bondingCurve:facts.bondingCurve,
    amountTokens:facts.amountTokens,usd:base.serviceFees.policy[input.tier==='pro'?'proUsd':'premierUsd'],tokenPriceUsd:facts.tokenPriceUsd,serviceFeeHash:base.policyHash,
    promotionPolicySha256:selected.policySha256,createdAt:new Date(databaseNow).toISOString(),expiresAt:new Date(databaseNow+600000).toISOString()};
   validateCustodyLaunchPromotionTerms({terms:termsFor(q,policy),policy,pins:pins(facts.assets,facts.agency),quote:q,now:databaseNow});
   return {row:{version:1,kind:'custody-launch-promotion-quote',id:quoteId,binding,quote:q,nativeQuote:facts.nativeQuote,pricingEvidence:facts.pricingEvidence,
    serviceFees:base.serviceFees,promotionPolicy:policy,baseLaunchServicePolicySha256:base.servicePolicySha256}};
  };mutations.add(work);
  await after(repository.issue({...scope(input),nonce},work));const result=await retained(input);assert(result.row,'Committed private promotion quote disappeared.');return structuredClone(result.row);
 }),inspect:value=>run(async()=>{
  const input=exact(value,['quoteId','mint','payer','tier']),{quoteId,...identity}=input;inputOf(identity);
  assert(typeof quoteId==='string'&&/^launch_tier_\d+_[a-f0-9]{16}$/.test(quoteId),'Private promotion quote ID required.');
  const saved=await retained(identity,quoteId);assert(saved.row,'Actual retained private promotion quote required.');return structuredClone(saved.row);
 }),stop(){stopped=true;repository.stop();},async drain(){while(active.size)await Promise.allSettled([...active]);await repository.drain();}});
}
