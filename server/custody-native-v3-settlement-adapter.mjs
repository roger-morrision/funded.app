// The collection signature selects the managed source. Neither the caller nor
// the signer supplies category amounts, custody keys, allocations or a signer.
import {finalizedMessageFee} from './finalized-message-fee.mjs';
import assert from 'node:assert/strict';
import {createHash} from 'node:crypto';
import {isDeepStrictEqual as same} from 'node:util';
import bs58 from 'bs58';
import {PublicKey,SystemProgram,Transaction} from '@solana/web3.js';
import {requirePostgresStoreIdentity,requireOwnedCustodyReservationRepository} from './postgres-store.mjs';
import {requireDevnetGenerationAdmission,requireDevnetGenerationSourceIdentity} from './devnet-generation-admission.mjs';
import {requireCustodyNativeTerminalConnection} from './custody-native-proof.mjs';
import {devnetGenerationDigest as hash} from './devnet-generation-policy.mjs';
import {verifyPairedClaimSignature} from './paired-claim-intent.mjs';
import {buildMintRouterV3AutoSettlementInstruction,verifyMintPolicyV3Account,verifyMintRouterV3Account} from '../mint-router-v3.js';
import {buildAgencyMintV3SettlementInstruction} from '../agency-mint-router-v3.js';
import {deriveSolCreditV3} from '../mint-router-v3-token.js';
import {readCustodyLaunchServicePolicy} from './custody-launch-service-quote.mjs';
import {verifyStandardAgencyMint,verifyStandardAgencyTerms} from './custody-launch-agency.mjs';
import {verifyPromotionAgencyTerms,verifyPromotionAgencyMint} from './custody-promotion-agency.mjs';
import {verifyPromotionSourceEligibility,requirePromotionSourceEligibility} from './custody-launch-promotion-source.mjs';
import {canonicalLaunchPolicy} from '../launch-policy-auth.js';
import {verifyV3PumpCollection} from './v3-collection-proof.mjs';
import {verifyV3LaunchRouterReadiness} from './v3-launch-readiness.mjs';
import {loadFinalizedV3Settlement} from './v3-settlement-proof.mjs';
import {v3AllocationPlan} from './v3-allocation-plan.mjs';
import {finalizedRewardProgramContext} from './reward-expiry-attempt.mjs';

const key=v=>new PublicKey(v),safe=n=>Number.isSafeInteger(n)&&n>=0;
const signatureOf=v=>typeof v==='string'&&v.length<=88&&bs58.decode(v).length===64&&bs58.encode(bs58.decode(v))===v;
const exact=(v,names)=>assert(v&&Object.getPrototypeOf(v)===Object.prototype&&same(Reflect.ownKeys(v).sort(),names.slice().sort())
  &&Object.values(Object.getOwnPropertyDescriptors(v)).every(d=>d.enumerable&&'value'in d),'Exact fixed settlement fields required.');
const claimFor=signature=>createHash('sha256').update('funded-v3-pump-collection:').update(signature).digest();
const profile='v3-settlement-sol';

export function buildCustodyV3Settlement(pins,blockhash){
  const agency=Object.hasOwn(pins,'agencyRevision');
  exact(pins,['generationId','programId','programDataSha256','authority','mint','creator','collectionSignature','collectedLamports',...(agency?['agencyRevision']:[])]);
  if(agency)assert(typeof pins.agencyRevision==='string'&&/^[1-9]\d{0,19}$/.test(pins.agencyRevision)&&BigInt(pins.agencyRevision)<=0xffffffffffffffffn);
  const {programId,authority,mint,creator,collectionSignature,collectedLamports}=pins;
  assert(signatureOf(collectionSignature)&&typeof collectedLamports==='string'&&/^[1-9]\d{0,19}$/.test(collectedLamports));
  for(const address of [programId,authority,mint,creator,blockhash])assert.equal(String(key(address)),address);
  const claimId=claimFor(collectionSignature);
  const build=agency?buildAgencyMintV3SettlementInstruction:buildMintRouterV3AutoSettlementInstruction;
  const built=build({programId,mint,authority,creator,claimId,expectedLamports:BigInt(collectedLamports),auto:true});
  const transaction=new Transaction({feePayer:key(authority),recentBlockhash:blockhash}).add(built.instruction);
  const intentHash=hash({domain:'funded.v3.managed-settlement.v1',...pins});
  return{...built,transaction,intentHash,intentId:'reward:settlement:'+intentHash};
}

// Public projection only. The writer independently re-reads and authenticates
// the source, launch and exact finalized native collection before each grant.
export function recordedSettlementPins(state,g,mint,collectionSignature){
  assert(signatureOf(collectionSignature));
  const launch=state.launches?.[mint],route=launch?.pumpFeeRoute,row=state.collections?.[collectionSignature];
  const {programId,programDataSha256,authority}=g.deployment;
  assert(launch?.mint===mint&&launch.onchainVerified===true&&launch.cluster==='devnet'&&route?.scope==='per-mint-v3'
    &&route.programId===programId&&route.initialAuthority===authority&&route.protocolSplit);
  const agency=route.protocolSplit.agencyPercent!==undefined;
  assert(agency===Boolean(launch.marketingAgency));
  assert(row?.signature===collectionSignature&&row.mint===mint&&row.cluster==='devnet'&&row.programId===programId
    &&row.status==='collected'&&row.onchainVerified===true&&row.attribution==='mint-verified'&&row.scope==='per-mint-v3'
    &&row.router===route.router&&launch.creator===route.router&&row.claimId===claimFor(collectionSignature).toString('hex'));
  for(const fact of [row,launch])if(Object.hasOwn(fact,'genesisHash'))assert.equal(fact.genesisHash,g.genesisHash);
  assert(typeof row.collectedLamports==='string'||safe(row.collectedLamports));
  return{generationId:g.generationId,programId,programDataSha256,authority,mint,creator:launch.creatorWallet,
    collectionSignature,collectedLamports:String(row.collectedLamports),...(agency?{agencyRevision:launch.marketingAgency.configRevision}:{})};
}

async function finalized(connection,signature,minimum,signer){
  const [tx,statuses]=await Promise.all([connection.getTransaction(signature,{commitment:'finalized',maxSupportedTransactionVersion:1}),
    connection.getSignatureStatuses([signature],{searchTransactionHistory:true})]);
  const status=statuses?.value?.[0];
  assert(tx?.meta?.err===null&&safe(tx.slot)&&tx.slot>=minimum&&status?.err===null&&status.confirmationStatus==='finalized'
    &&status.slot===tx.slot&&safe(statuses.context?.slot)&&statuses.context.slot>=tx.slot);
  const {message,signatures}=tx.transaction;
  assert(same(signatures,[signature])&&message.header.numRequiredSignatures===1&&String((message.staticAccountKeys||message.accountKeys)[0])===signer);
  verifyPairedClaimSignature(Buffer.from(message.serialize()),Buffer.from(bs58.decode(signature)),key(signer));
  return tx;
}

async function managedSource(store,generation,collectionSignature){
  const owned=requireDevnetGenerationAdmission(generation),g=owned.policy.generation,{connection,env}=owned.context;
  generation.assertStoreBindings({store});
  assert.equal(requirePostgresStoreIdentity(store),requirePostgresStoreIdentity(owned.store));
  assert(owned.context.custodyBootstrap&&env.FUNDED_V3_SETTLEMENT_ENABLED==='true'&&env.FUNDED_V3_AUTO_SETTLEMENT_ENABLED==='true'
    &&g.deployment.authority!==g.deployment.keeper,'Explicit automatic settlement and distinct generation roles required.');
  await generation.assertReleaseCurrent();
  const state=await store.read(),row=state.collections?.[collectionSignature],mint=row?.mint;
  const pins=recordedSettlementPins(state,g,mint,collectionSignature);
  const {creator,programId,authority,programDataSha256,collectedLamports}=pins;
  const launch=state.launches[mint],split=launch.pumpFeeRoute.protocolSplit;
  const canonical=pins.agencyRevision?canonicalLaunchPolicy(launch):null;let standardAgency,paid,paidPins,paidCap;
  if(pins.agencyRevision){
    assert.equal(env.FUNDED_V3_AGENCY_ENABLED,'true');
    if(!canonical.promotion){standardAgency=readCustodyLaunchServicePolicy(owned.context).standardAgency;verifyStandardAgencyTerms(canonical,standardAgency);}
  }
  const available=current=>{
    assert(same(current.collections?.[collectionSignature],row)&&same(current.launches?.[mint],launch),'Managed collection changed.');
    assert(!Object.hasOwn(current.v3Settlements||{},collectionSignature)
      &&!Object.values(current.v3Settlements||{}).some(s=>s?.collectionSignature===collectionSignature||s?.claimId===row.claimId),
    'A retained settlement is original-only.');
    assert(!Object.entries(current.collections||{}).some(([id,r])=>id!==collectionSignature&&(r?.signature===collectionSignature||r?.claimId===row.claimId)));
  };
  available(state);
  const scope=requireDevnetGenerationSourceIdentity(await generation.inspectSource({source:{kind:'protected-v3-launch',mint}}));
  assert(scope.generation===generation&&scope.generationIdentityDigest===generation.publicDescriptor().generationIdentityDigest);
  if(canonical?.promotion){
    assert(pins.agencyRevision&&!standardAgency);const p={context:owned.context,generation,mint,sourceHash:scope.sourceHash},cap=await verifyPromotionSourceEligibility(p);paid=requirePromotionSourceEligibility(cap,p);paidPins=p;paidCap=cap;
    for(const [name,value]of Object.entries({generationId:g.generationId,generationIdentityDigest:scope.generationIdentityDigest,genesisHash:g.genesisHash,programId,programDataSha256,authority,mint,sourceHash:scope.sourceHash}))assert.equal(paid.descriptor[name],value,'Paid settlement source binding differs.');
    assert(paid.descriptor.promotion&&paid.terms.promotionAgency&&!Object.hasOwn(paid.descriptor,'standard')&&!Object.hasOwn(paid.terms,'standardAgency')&&same(paid.terms.policy,canonical),'Distinct captured paid settlement source required.');verifyPromotionAgencyTerms(canonical,paid.terms.promotionAgency);
    assert(typeof row.custodyReservationId==='string'&&/^[a-f0-9]{64}$/.test(row.custodyReservationId));const repository=requireOwnedCustodyReservationRepository(store),original=await repository.read({genesisHash:g.genesisHash,authority,reservationId:row.custodyReservationId}),native=original?.terminal?.nativeEvidence;
    assert(requireOwnedCustodyReservationRepository(store)===repository&&same(requirePromotionSourceEligibility(cap,p),paid));
    assert(original?.reservationId===row.custodyReservationId&&original.original?.signature===collectionSignature&&original.terminal?.outcome==='succeeded'&&native?.kind==='exact-pump-curve-sol-collection-v1'&&same(native.collection,row)&&native.source?.sourceHash===scope.sourceHash&&native.source.generationIdentityDigest===scope.generationIdentityDigest&&same(native.source.promotion,paid.descriptor.promotion)&&same(native.source.promotionAgency,paid.terms.promotionAgency)&&same(native.source.promotionTerms,canonical)&&!Object.hasOwn(native.source,'standardAgency')&&!Object.hasOwn(native.source,'standard'),'Actual retained private paid collection required.');
    assert(original.request?.generationId===g.generationId&&original.request.generationIdentityDigest===scope.generationIdentityDigest&&original.request.genesisHash===g.genesisHash&&original.request.authority===authority&&same(original.request.sources,[{kind:'protected-v3-launch',mint,sourceHash:scope.sourceHash}]));
  }
  const tx=await finalized(connection,collectionSignature,Math.max(g.baseline.slot,scope.nativeSlot),g.deployment.keeper);
  const proof=await verifyV3PumpCollection({transaction:tx,signature:collectionSignature,programId,mint,expectedLamports:collectedLamports});
  assert(proof&&proof.router===row.router&&proof.claimId.toString('hex')===row.claimId&&String(proof.expectedLamports)===collectedLamports);
  if(Object.hasOwn(row,'slot'))assert.equal(row.slot,tx.slot);
  const readiness=await verifyV3LaunchRouterReadiness({connection,programId,cluster:'devnet',expectedProgramDataSha256:programDataSha256,mint,
    creatorWallet:creator,initialAuthority:authority,split,directedShares:launch.feeDistribution?.creatorDirected?.shares,requireProtectedPolicy:true,
    agencySelection:launch.marketingAgency});
  assert(readiness.ready&&readiness.protectedPolicy===true&&readiness.configuredRouter===proof.router);
  await generation.assertReleaseCurrent();available(await store.read());
  if(paid)assert(same(requirePromotionSourceEligibility(paidCap,paidPins),paid),'Paid source changed during native settlement review.');
  const terms={mint,onchainVerified:true,cluster:'devnet',creatorWallet:creator,feeDistribution:launch.feeDistribution,
    pumpFeeRoute:{scope:'per-mint-v3',programId,protocolSplit:split},...(launch.xUserId?{xUserId:launch.xUserId}:{})};
  return{pins,terms,...(standardAgency?{standardAgency,marketingAgency:launch.marketingAgency}:{}),...(paid?{promotion:paid.descriptor.promotion,promotionAgency:paid.terms.promotionAgency,promotionTerms:canonical,marketingAgency:launch.marketingAgency}:{}),
    sourceHash:scope.sourceHash,generationIdentityDigest:scope.generationIdentityDigest,genesisHash:g.genesisHash,
    collectionSlot:tx.slot,collectionHash:hash(row)};
}

function requestFor(source,blockhash,lastValidBlockHeight){
  const {pins,sourceHash,generationIdentityDigest,genesisHash}=source,{generationId,authority,mint,programId,collectionSignature}=pins;
  assert(safe(lastValidBlockHeight)&&lastValidBlockHeight>0);
  const built=buildCustodyV3Settlement(pins,blockhash);
  return{version:1,generationId,generationIdentityDigest,genesisHash,authority,family:'reward',phase:'settlement',
    intentId:built.intentId,intentHash:built.intentHash,resourceKey:'v3-settlement:'+programId+':'+mint,
    sources:[{kind:'protected-v3-launch',mint,sourceHash}],receivingWallets:built.vaults.map(String),
    adapter:{kind:profile,input:{mint,programId,programDataSha256:pins.programDataSha256,collectionSignature,blockhash,lastValidBlockHeight}},
    transactionBase64:built.transaction.serialize({requireAllSignatures:false,verifySignatures:false}).toString('base64')};
}

export async function prepareCustodyV3SettlementRequest(options){
  exact(options,['store','generation','collectionSignature','blockhash','lastValidBlockHeight']);
  const {store,generation,collectionSignature,blockhash,lastValidBlockHeight}=options;
  const source=await managedSource(store,generation,collectionSignature);
  return requestFor(source,blockhash,lastValidBlockHeight);
}

export function settlementCustodyCosts({built,fee,claimRent,vaultRent,categoryLamports,vaultBalances}){
  const count=built.vaults.length;
  assert([7,8].includes(count)&&[fee,claimRent,vaultRent].every(n=>safe(n)&&n>0)&&categoryLamports.length===count&&vaultBalances.length===count&&vaultBalances.every(safe));
  const rentItems=[{kind:'v3-claim',address:String(built.claim),space:count===8?152:144,lamports:String(claimRent)}];
  for(const [i,amount] of categoryLamports.entries()){
    assert(/^(0|[1-9]\d*)$/.test(amount));
    if(BigInt(amount)>0n&&vaultBalances[i]<vaultRent)rentItems.push({kind:'v3-category-vault',address:String(built.vaults[i]),space:0,lamports:String(vaultRent-vaultBalances[i])});
  }
  const rent=rentItems.reduce((sum,item)=>sum+BigInt(item.lamports),0n);
  return{networkFeeLamports:String(fee),priorityFeeLamports:'0',authorityRentLamports:String(rent),walletRentLamports:'0',rentItems,
    maximumAuthorityDebitLamports:String(BigInt(fee)+rent),maximumWalletDebitLamports:'0'};
}

async function snapshot(connection,addresses,minContextSlot){
  const read=await connection.getMultipleAccountsInfoAndContext(addresses,{commitment:'finalized',minContextSlot});
  assert(safe(read.context?.slot)&&read.context.slot>=minContextSlot&&read.value?.length===addresses.length);
  const accounts=new Map(addresses.map((address,n)=>[String(address),read.value[n]]));
  return{slot:read.context.slot,accounts,getAccountInfo:async address=>accounts.get(String(address))};
}

async function settlementBefore(connection,source,built,routerRent){
  const {pins,terms}=source,{programId,mint,creator,authority,collectedLamports}=pins;
  const credit=pins.agencyRevision?deriveSolCreditV3(programId,mint):null;
  const read=await snapshot(connection,[built.router.address,built.policy.address,built.claim,...built.vaults,...(credit?[credit]:[])],source.collectionSlot);
  assert.equal(read.accounts.get(String(built.claim)),null,'An existing settlement receipt is recovery only.');
  if(credit){
    assert.equal(read.accounts.get(String(credit)),null,'Paired conversion credits require their own reviewed settlement.');
    if(source.promotion){assert(source.promotionAgency&&source.promotionTerms&&!source.standardAgency);verifyPromotionAgencyMint(read.accounts.get(String(built.policy.address)),source.promotionTerms,source.promotionAgency);}
    else{assert(!source.promotionAgency&&!source.promotionTerms);verifyStandardAgencyMint(read.accounts.get(String(built.policy.address)),{mint,feeRouterProgramId:programId,feeRouterInitialAuthority:authority,
      creatorWallet:creator,...terms.feeDistribution.creatorDirected.shares,protocolSplit:terms.pumpFeeRoute.protocolSplit,
      marketingAgency:source.marketingAgency},source.standardAgency);}
  }
  const params={connection:read,programId,mint,initialAuthority:authority};
  const router=await verifyMintRouterV3Account(params);
  const policy=await verifyMintPolicyV3Account({...params,creator,split:terms.pumpFeeRoute.protocolSplit});
  assert(router.verified&&policy.verified&&policy.protectedPolicy&&policy.allocationModel==='carry');
  const prior=policy.settledLamports,gross=BigInt(collectedLamports),after=prior+gross;
  assert(after<=0xffffffffffffffffn);
  const dust=prior-policy.paidLamports.reduce((sum,n)=>sum+n,0n),balance=read.accounts.get(String(router.address)).lamports;
  assert(safe(balance)&&BigInt(balance)>=BigInt(routerRent)+dust+gross,'Insufficient fresh router principal.');
  const vaultBalances=built.vaults.map(vault=>{
    const a=read.accounts.get(String(vault));
    if(a===null)return 0;
    assert(a.owner.equals(SystemProgram.programId)&&a.executable===false&&a.data.length===0&&safe(a.lamports));return a.lamports;
  });
  // Both verified carry layouts use the difference between cumulative floors.
  // No paired credit is included in the native settled total.
  const categoryLamports=[8000000,...policy.protocolUnits].map(units=>String(after*BigInt(units)/10000000n-prior*BigInt(units)/10000000n));
  const position={settledBeforeLamports:String(prior),settledAfterLamports:String(after),creatorPoolBeforeLamports:String(policy.paidLamports[0]),
    creatorPoolAfterLamports:String(policy.paidLamports[0]+BigInt(categoryLamports[0]))};
  const settlement={mint,programId,collectionSignature:pins.collectionSignature,allocationModel:'carry',categoryLamports,expectedLamports:collectedLamports,position};
  const {settlementSignature,...allocation}=v3AllocationPlan({launch:terms,settlement});
  return{slot:read.slot,vaultBalances,position,categoryLamports,allocation};
}

export async function verifyCustodyV3SettlementQuote({context,request,wire}){
  try{
    const {store,generation,connection}=context;
    assert.equal(requireDevnetGenerationAdmission(generation).context.connection,connection);
    assert.equal(request.adapter.kind,profile);
    const {collectionSignature,blockhash,lastValidBlockHeight}=request.adapter.input;
    const source=await managedSource(store,generation,collectionSignature),{pins}=source;
    assert(same(request,requestFor(source,blockhash,lastValidBlockHeight)));
    const built=buildCustodyV3Settlement(pins,blockhash),message=built.transaction.compileMessage();
    assert(wire.message.equals(built.transaction.serializeMessage())&&same(wire.requiredSigners,[pins.authority])&&wire.signatures.length===0);
    const [claimRent,vaultRent,routerRent]=await Promise.all([pins.agencyRevision?152:144,0,106].map(space=>connection.getMinimumBalanceForRentExemption(space,'finalized')));
    assert(safe(routerRent)&&routerRent>0);
    const before=await settlementBefore(connection,source,built,routerRent);
    const code=await finalizedRewardProgramContext({connection,cluster:'devnet',programId:pins.programId,
      expectedProgramDataSha256:pins.programDataSha256,transactionSlot:before.slot});
    const minContextSlot=Math.max(before.slot,code.programDataContextSlot);
    const fee=await finalizedMessageFee(connection,message,minContextSlot);
    assert(safe(fee.context?.slot)&&fee.context.slot>=minContextSlot);
    const commitment={commitment:'finalized',minContextSlot:fee.context.slot};
    const [valid,height]=await Promise.all([connection.isBlockhashValid(blockhash,commitment),connection.getBlockHeight(commitment)]);
    assert(valid?.value===true&&safe(valid.context?.slot)&&valid.context.slot>=fee.context.slot&&safe(height)&&height<=lastValidBlockHeight);
    const costs=settlementCustodyCosts({built,fee:fee.value,claimRent,vaultRent,...before});
    assert(same(source,await managedSource(store,generation,collectionSignature)),'Settlement source changed during native quote.');
    const quote={version:1,phase:'settlement',intentHash:built.intentHash,beforeHash:hash(before),feePayer:pins.authority,...costs};
    return{family:'reward',phase:'settlement',intentHash:built.intentHash,intentId:built.intentId,resourceKey:request.resourceKey,quote,
      source:{version:1,financialAdmission:false,v3Settlement:{source,before,claimRent,vaultRent}},
      minimumSlot:valid.context.slot,policy:{authorityFloorLamports:'3000000000',authorityFloorComparison:'gte',developerRollingCapLamports:null,resourceMode:'exclusive'},
      economicAliases:['v3-settlement:v1:'+pins.programId+':'+String(built.claim)],resolvedAccountKeys:message.accountKeys.map(String)};
  }catch{return null;}
}

export async function verifyCustodyV3SettlementTerminal({context,descriptor}){
  try{
    const owned=requireDevnetGenerationAdmission(context.generation);
    context.generation.assertStoreBindings({store:context.store});
    assert.equal(requirePostgresStoreIdentity(context.store),requirePostgresStoreIdentity(owned.store));
    if(context.connection!==owned.context.connection)assert.equal(requireCustodyNativeTerminalConnection(context),owned.context.connection);
    const {request,original,quote}=descriptor,{source,before,claimRent,vaultRent}=quote.nativeSource.v3Settlement;
    const {pins,terms}=source,{mint,creator,authority,programId,programDataSha256,collectionSignature,collectedLamports}=pins;
    const {blockhash,lastValidBlockHeight}=request.adapter.input;
    assert(source.generationIdentityDigest===context.generation.publicDescriptor().generationIdentityDigest&&source.genesisHash===owned.policy.generation.genesisHash);
    assert(same(request,requestFor(source,blockhash,lastValidBlockHeight)));
    const built=buildCustodyV3Settlement(pins,blockhash),signed=Transaction.from(Buffer.from(original.transactionBase64,'base64'));
    assert(signed.verifySignatures()&&bs58.encode(signed.signature)===original.signature&&signed.serializeMessage().equals(built.transaction.serializeMessage()));
    const {connection}=context,tx=await finalized(connection,original.signature,before.slot,authority);
    assert(safe(tx.blockTime)&&tx.blockTime>0&&safe(tx.blockTime*1000),'Finalized settlement qualification time required.');
    assert(Buffer.from(tx.transaction.message.serialize()).equals(signed.serializeMessage()));
    const {preBalances:pre,postBalances:post,fee,loadedAddresses,preTokenBalances,postTokenBalances}=tx.meta;
    const names=signed.compileMessage().accountKeys.map(String);
    assert(pre.length===names.length&&post.length===names.length&&pre.every(safe)&&post.every(safe)&&String(fee)===quote.quote.networkFeeLamports);
    assert(!loadedAddresses?.writable?.length&&!loadedAddresses?.readonly?.length&&!preTokenBalances?.length&&!postTokenBalances?.length);
    const code=await finalizedRewardProgramContext({connection,cluster:'devnet',programId,expectedProgramDataSha256:programDataSha256,transactionSlot:tx.slot});
    const read=await snapshot(connection,[built.claim,built.policy.address,...(pins.agencyRevision?[deriveSolCreditV3(programId,mint)]:[])],Math.max(tx.slot,code.programDataContextSlot));
    if(source.promotion){assert(source.promotionAgency&&source.promotionTerms&&!source.standardAgency&&read.accounts.get(String(deriveSolCreditV3(programId,mint)))===null);verifyPromotionAgencyMint(read.accounts.get(String(built.policy.address)),source.promotionTerms,source.promotionAgency);}
    const claim=read.accounts.get(String(built.claim));
    assert(claim?.owner.equals(key(programId))&&claim.executable===false&&claim.data.length===(pins.agencyRevision?152:144)&&safe(claim.lamports)&&claim.lamports>=claimRent);
    const snapshotConnection=new Proxy(connection,{get(target,name){
      if(name==='getTransaction')return async(signature,...args)=>signature===original.signature?tx:target.getTransaction(signature,...args);
      if(name==='getAccountInfo')return read.getAccountInfo;
      if(name==='getAccountInfoAndContext')return async address=>({context:{slot:read.slot},value:await read.getAccountInfo(address)});
      const value=Reflect.get(target,name,target);return typeof value==='function'?value.bind(target):value;
    }});
    const proof=await loadFinalizedV3Settlement({connection:snapshotConnection,signature:original.signature,programId,mint,authority,creator,
      claimId:claimFor(collectionSignature),expectedLamports:BigInt(collectedLamports),split:terms.pumpFeeRoute.protocolSplit,includePosition:true});
    assert(proof?.authorization==='authority-fixed-policy'&&proof.allocationModel==='carry'&&same(proof.categoryLamports,before.categoryLamports));
    const {policySettledLamports,...position}=proof.position;
    assert(same(position,before.position));
    const allocationPlan=v3AllocationPlan({launch:terms,settlement:{...proof,programId,collectionSignature,settlementSignature:original.signature}});
    assert(same(allocationPlan,{...before.allocation,settlementSignature:original.signature}));
    const vaultBalances=built.vaults.map(v=>pre[names.indexOf(String(v))]);
    const costs=settlementCustodyCosts({built,fee,claimRent,vaultRent,categoryLamports:proof.categoryLamports,vaultBalances});
    assert(BigInt(costs.maximumAuthorityDebitLamports)<=BigInt(quote.quote.maximumAuthorityDebitLamports));
    const total=proof.categoryLamports.reduce((sum,n)=>sum+BigInt(n),0n);
    const deltas=new Map([[authority,-BigInt(costs.maximumAuthorityDebitLamports)],[String(built.claim),BigInt(claimRent)],[String(built.router.address),-total]]);
    assert.equal(pre[names.indexOf(String(built.claim))],0);
    for(const [i,vault] of built.vaults.entries()){
      const rent=costs.rentItems.find(item=>item.address===String(vault));
      deltas.set(String(vault),BigInt(proof.categoryLamports[i])+BigInt(rent?.lamports||0));
    }
    assert.equal(deltas.size,3+built.vaults.length);
    names.forEach((name,i)=>assert.equal(BigInt(post[i])-BigInt(pre[i]),deltas.get(name)||0n));
    return{outcome:'succeeded',transactionSlot:tx.slot,programDataContextSlot:code.programDataContextSlot,accountContextSlot:read.slot,
      actualAuthorityDebitLamports:costs.maximumAuthorityDebitLamports,actualWalletDebitLamports:'0',
      nativeEvidence:{kind:'exact-v3-settlement-sol-v1',source,proof:{...proof,position},allocationPlan,rentItems:costs.rentItems}};
  }catch{return null;}
}
