// One protected native-SOL Pump curve collection per verified settlement position.
// A previous unacknowledged attempt keeps the same immutable preparation alias.
import {finalizedMessageFee} from './finalized-message-fee.mjs';
import assert from 'node:assert/strict';
import {isDeepStrictEqual as same} from 'node:util';
import {PublicKey,Transaction,SystemProgram} from '@solana/web3.js';
import {PUMP_SDK,PUMP_PROGRAM_ID,bondingCurvePda,creatorVaultPda} from '@pump-fun/pump-sdk';
import {NATIVE_MINT} from '@solana/spl-token';
import {requirePostgresStoreIdentity,requireOwnedCustodyReservationRepository} from './postgres-store.mjs';
import {requireDevnetGenerationAdmission,requireDevnetGenerationSourceIdentity} from './devnet-generation-admission.mjs';
import {devnetGenerationDigest as hash} from './devnet-generation-policy.mjs';
import {requireCustodyNativeTerminalConnection,requireCustodyNativeTerminal} from './custody-native-proof.mjs';
import {requireArchivedCustodyOriginal} from './custody-reservation-journal.mjs';
import {readCustodyPolicyFile,readCustodyLaunchServicePolicy} from './custody-launch-service-quote.mjs';
import {verifyStandardAgencyMint,verifyStandardAgencyTerms} from './custody-launch-agency.mjs';
import {verifyPromotionAgencyTerms,verifyPromotionAgencyMint} from './custody-promotion-agency.mjs';
import {verifyPromotionSourceEligibility,requirePromotionSourceEligibility} from './custody-launch-promotion-source.mjs';
import {canonicalLaunchPolicy} from '../launch-policy-auth.js';
import {buildNativeCreatorFeeCollectionInstruction} from './pump-fee-collection.mjs';
import {verifyV3PumpCollection} from './v3-collection-proof.mjs';
import {deriveAgencyPolicyV3} from '../agency-mint-router-v3.js';
import {deriveMintRouterV3,verifyMintPolicyV3Account,verifyMintRouterV3Account} from '../mint-router-v3.js';
import {finalizedRewardProgramContext} from './reward-expiry-attempt.mjs';
import {configuredDevnetProgram} from '../configured-devnet-program.js';
import {pausedFeeCollectionMints} from './fee-collection-pause.mjs';
import {trackProcessOperation} from './process-lifecycle.mjs';

const kind='pump-curve-sol-collection',safe=n=>Number.isSafeInteger(n)&&n>=0,key=n=>new PublicKey(n);
export function pumpKeeperPolicy(g,binding){
  const {programId,programDataSha256,authority,keeper}=g.deployment;
  const upgradeAuthority=configuredDevnetProgram('devnet',programId)?.upgradeAuthority;
  assert(![authority,g.appTradeFees.referralVault,g.appTradeFees.treasury,programId,upgradeAuthority].includes(keeper),'A dedicated generation keeper is required.');
  return{version:1,kind,generationId:g.generationId,generationIdentityDigest:binding.generationIdentityDigest,genesisHash:g.genesisHash,
    programId,programDataSha256,authority,keeper,maximumFeeLamports:'5000',floorPolicy:'rent-exempt-system-account',
    priorityFeeLamports:'0',maximumRentLamports:'0'};
}

export function keeperCollectionCosts({keeper,fee,rent,policySha256}){
  assert(safe(fee)&&fee>0&&fee<=5000&&safe(rent)&&rent>0&&/^[a-f0-9]{64}$/.test(policySha256));
  return{family:'reward',phase:'collection',
    policy:{kind,keeper,policySha256,keeperFloorLamports:String(rent),resourceMode:'exclusive'},
    quote:{version:1,phase:'collection',feePayer:keeper,networkFeeLamports:String(fee),priorityFeeLamports:'0',
      authorityRentLamports:'0',walletRentLamports:'0',rentItems:[],maximumAuthorityDebitLamports:'0',maximumWalletDebitLamports:'0'}};
}

export function recordedPumpCollectionPins(state,g,mint){
  const {authority,programId,programDataSha256,keeper}=g.deployment;
  const launch=state.launches?.[mint],route=launch?.pumpFeeRoute;
  assert(launch?.mint===mint&&launch.onchainVerified===true&&launch.cluster==='devnet'&&route?.scope==='per-mint-v3'
    &&route.programId===programId&&route.initialAuthority===authority&&route.router===String(deriveMintRouterV3(programId,mint).address)
    &&launch.creator===route.router&&launch.marketingAgency&&route.protocolSplit.agencyPercent!==undefined);
  if(Object.hasOwn(launch,'genesisHash'))assert.equal(launch.genesisHash,g.genesisHash);
  let settled=0n;
  for(const row of Object.values(state.v3Settlements||{})){
    if(row?.mint!==mint)continue;
    assert(row.status==='finalized'&&row.programId===programId&&/^[1-9]\d{0,19}$/.test(row.position?.settledAfterLamports));
    const value=BigInt(row.position.settledAfterLamports);
    if(value>settled)settled=value;
  }
  return{generationId:g.generationId,authority,programId,programDataSha256,keeper,mint,settledLamports:String(settled)};
}

export const pumpCollectionIntentHash=pins=>hash({domain:'funded.v3.pump-curve-sol-collection.v1',...pins});
export async function buildCustodyPumpCollection(pins,blockhash){
  const {programId,mint,authority,keeper,settledLamports}=pins;
  assert(keeper!==authority&&/^(0|[1-9]\d{0,19})$/.test(settledLamports)&&BigInt(settledLamports)<=0xffffffffffffffffn);
  for(const address of [programId,keeper,authority,mint,blockhash])assert.equal(String(key(address)),address);
  const router=deriveMintRouterV3(programId,mint).address,vault=creatorVaultPda(router);
  const transaction=new Transaction({feePayer:key(keeper),recentBlockhash:blockhash}).add(await buildNativeCreatorFeeCollectionInstruction(router));
  const intentHash=pumpCollectionIntentHash(pins);
  return{transaction,router,vault,intentHash,intentId:'reward:collection:'+intentHash};
}

async function sourceOf(store,generation,mint,settledLamports){
  const owned=requireDevnetGenerationAdmission(generation),g=owned.policy.generation,{env}=owned.context;
  generation.assertStoreBindings({store});
  assert.equal(requirePostgresStoreIdentity(store),requirePostgresStoreIdentity(owned.store));
  assert(!pausedFeeCollectionMints(env).has(mint));
  assert(owned.context.custodyBootstrap&&env.FUNDED_V3_COLLECTION_ENABLED==='true'&&env.FUNDED_V3_AGENCY_ENABLED==='true');
  await generation.assertReleaseCurrent();
  const policySha256=env.FUNDED_CUSTODY_KEEPER_POLICY_SHA256;
  assert(same(readCustodyPolicyFile(env.FUNDED_CUSTODY_KEEPER_POLICY_FILE,policySha256),pumpKeeperPolicy(g,generation.publicDescriptor())));
  const state=await store.read(),pins=recordedPumpCollectionPins(state,g,mint),launch=state.launches[mint];
  assert.equal(pins.settledLamports,settledLamports);
  const terms=canonicalLaunchPolicy(launch);let standardAgency,paid;
  if(!terms.promotion){standardAgency=readCustodyLaunchServicePolicy(owned.context).standardAgency;verifyStandardAgencyTerms(terms,standardAgency);}
  const scope=requireDevnetGenerationSourceIdentity(await generation.inspectSource({source:{kind:'protected-v3-launch',mint}}));
  assert(scope.generation===generation&&scope.generationIdentityDigest===generation.publicDescriptor().generationIdentityDigest);
  if(terms.promotion){
    const p={context:owned.context,generation,mint,sourceHash:scope.sourceHash},cap=await verifyPromotionSourceEligibility(p);paid=requirePromotionSourceEligibility(cap,p);
    for(const [name,value]of Object.entries({generationId:g.generationId,generationIdentityDigest:scope.generationIdentityDigest,genesisHash:g.genesisHash,programId:g.deployment.programId,programDataSha256:g.deployment.programDataSha256,authority:g.deployment.authority,mint,sourceHash:scope.sourceHash}))assert.equal(paid.descriptor[name],value,'Paid collection source binding differs.');
    assert(paid.descriptor.promotion&&paid.terms.promotionAgency&&!Object.hasOwn(paid.descriptor,'standard')&&!Object.hasOwn(paid.terms,'standardAgency')&&same(paid.terms.policy,terms),'Distinct captured paid collection source required.');
    verifyPromotionAgencyTerms(terms,paid.terms.promotionAgency);
  }
  const source={pins,policySha256,launchHash:hash(canonicalLaunchPolicy(launch)),sourceHash:scope.sourceHash,generationIdentityDigest:scope.generationIdentityDigest,
    genesisHash:g.genesisHash,launchSlot:scope.nativeSlot,...(paid?{promotion:paid.descriptor.promotion,promotionAgency:paid.terms.promotionAgency,promotionTerms:terms}:{})};
  return{source,launch,standardAgency};
}

async function requestFor(source,blockhash,lastValidBlockHeight){
  const {pins,generationIdentityDigest,genesisHash,sourceHash}=source;
  const {generationId,authority,mint,programId,programDataSha256,settledLamports}=pins;
  assert(safe(lastValidBlockHeight)&&lastValidBlockHeight>0);
  const built=await buildCustodyPumpCollection(pins,blockhash);
  return{version:1,generationId,generationIdentityDigest,genesisHash,authority,family:'reward',phase:'collection',
    intentId:built.intentId,intentHash:built.intentHash,resourceKey:'pump-curve-sol:'+programId+':'+mint,
    sources:[{kind:'protected-v3-launch',mint,sourceHash}],receivingWallets:[String(built.router)],
    adapter:{kind,input:{programId,programDataSha256,mint,settledLamports,blockhash,lastValidBlockHeight}},
    transactionBase64:built.transaction.serialize({requireAllSignatures:false,verifySignatures:false}).toString('base64')};
}

export async function prepareCustodyPumpCollectionRequest({store,generation,mint,settledLamports,blockhash,lastValidBlockHeight}){
  const {source}=await sourceOf(store,generation,mint,settledLamports);
  return requestFor(source,blockhash,lastValidBlockHeight);
}

async function accountsBefore(connection,{source,launch,standardAgency},built,rent){
  const {mint,programId,authority,keeper,settledLamports}=source.pins;
  const addresses=[key(keeper),built.vault,built.router,deriveAgencyPolicyV3(programId,mint).address,bondingCurvePda(key(mint))];
  const read=await connection.getMultipleAccountsInfoAndContext(addresses,{commitment:'finalized',minContextSlot:source.launchSlot});
  assert(safe(read.context?.slot)&&read.context.slot>=source.launchSlot&&read.value.length===addresses.length);
  const [payer,vault,,policyAccount,curveAccount]=read.value;
  for(const a of [payer,vault])assert(a?.owner.equals(SystemProgram.programId)&&a.executable===false&&a.data.length===0&&safe(a.lamports));
  assert(vault.lamports>rent,'No native curve fees above the vault rent floor.');
  assert(curveAccount?.owner.equals(PUMP_PROGRAM_ID)&&curveAccount.executable===false);
  const curve=PUMP_SDK.decodeBondingCurveNullable(curveAccount);
  assert(curve?.complete===false&&curve.creator.equals(built.router)&&(!curve.quoteMint||curve.quoteMint.equals(PublicKey.default)||curve.quoteMint.equals(NATIVE_MINT)));
  const params={connection:{getAccountInfo:async address=>read.value[addresses.findIndex(a=>a.equals(address))]},programId,mint,initialAuthority:authority};
  const router=await verifyMintRouterV3Account(params),split=launch.pumpFeeRoute.protocolSplit;
  const policy=await verifyMintPolicyV3Account({...params,creator:launch.creatorWallet,split});
  assert(router.verified&&policy.verified&&policy.protectedPolicy&&policy.allocationModel==='carry'&&String(policy.settledLamports)===settledLamports);
  if(source.promotion){assert(source.promotionAgency&&source.promotionTerms&&!standardAgency);verifyPromotionAgencyMint(policyAccount,source.promotionTerms,source.promotionAgency);}
  else{assert(!source.promotionAgency&&!source.promotionTerms);verifyStandardAgencyMint(policyAccount,{mint,feeRouterProgramId:programId,feeRouterInitialAuthority:authority,creatorWallet:launch.creatorWallet,
    ...launch.feeDistribution.creatorDirected.shares,protocolSplit:split,marketingAgency:launch.marketingAgency},standardAgency);}
  return read.context.slot;
}

export async function verifyCustodyPumpCollectionQuote({context,request,wire}){
  try{
    const {store,generation,connection}=context;
    assert.equal(requireDevnetGenerationAdmission(generation).context.connection,connection);
    const {mint,settledLamports,blockhash,lastValidBlockHeight}=request.adapter.input;
    const active=await sourceOf(store,generation,mint,settledLamports),{source}=active,{pins}=source;
    assert(same(request,await requestFor(source,blockhash,lastValidBlockHeight)));
    const built=await buildCustodyPumpCollection(pins,blockhash),message=built.transaction.compileMessage();
    assert(wire.message.equals(built.transaction.serializeMessage())&&same(wire.requiredSigners,[pins.keeper])&&wire.signatures.length===0);
    const rent=await connection.getMinimumBalanceForRentExemption(0,'finalized');
    const slot=await accountsBefore(connection,active,built,rent);
    const code=await finalizedRewardProgramContext({connection,cluster:'devnet',programId:pins.programId,
      expectedProgramDataSha256:pins.programDataSha256,transactionSlot:slot});
    const minContextSlot=Math.max(slot,code.programDataContextSlot);
    const fee=await finalizedMessageFee(connection,message,minContextSlot);
    assert(safe(fee.context?.slot)&&fee.context.slot>=minContextSlot);
    const commitment={commitment:'finalized',minContextSlot:fee.context.slot};
    const [valid,height]=await Promise.all([connection.isBlockhashValid(blockhash,commitment),connection.getBlockHeight(commitment)]);
    assert(valid?.value===true&&safe(valid.context?.slot)&&valid.context.slot>=fee.context.slot&&safe(height)&&height<=lastValidBlockHeight);
    const costs=keeperCollectionCosts({keeper:pins.keeper,fee:fee.value,rent,policySha256:source.policySha256});
    assert(same(source,(await sourceOf(store,generation,mint,settledLamports)).source));
    return{...costs,intentHash:built.intentHash,intentId:built.intentId,resourceKey:request.resourceKey,
      quote:{...costs.quote,intentHash:built.intentHash,beforeHash:hash(source)},
      source:{version:1,financialAdmission:false,pumpCollection:source},minimumSlot:valid.context.slot,
      economicAliases:['pump-curve-sol:v1:'+pins.programId+':'+mint+':'+settledLamports],resolvedAccountKeys:message.accountKeys.map(String)};
  }catch{return null;}
}

// Called only after the shared verifier matches the archived message, signatures,
// finalized status, account order, network fee and contextual observation slots.
export async function verifyCustodyPumpCollectionTerminal({context,descriptor}){
  const {generation,store,connection}=context,owned=requireDevnetGenerationAdmission(generation);
  generation.assertStoreBindings({store});
  assert.equal(requireCustodyNativeTerminalConnection(context),owned.context.connection);
  const {request,quote,original}=descriptor,source=quote.nativeSource.pumpCollection,{pins}=source;
  const {mint,programId,programDataSha256,keeper}=pins,{blockhash,lastValidBlockHeight}=request.adapter.input;
  assert(source.generationIdentityDigest===generation.publicDescriptor().generationIdentityDigest&&source.genesisHash===owned.policy.generation.genesisHash);
  assert(same(request,await requestFor(source,blockhash,lastValidBlockHeight)));
  const {signature}=original,tx=await connection.getTransaction(signature,{commitment:'finalized',maxSupportedTransactionVersion:1});
  const proof=await verifyV3PumpCollection({transaction:tx,signature,mint,programId});
  assert(proof&&proof.expectedLamports>0n&&tx.slot>=source.launchSlot&&safe(tx.blockTime)&&tx.blockTime>0);
  const {vault,router}=await buildCustodyPumpCollection(pins,blockhash);
  const {preBalances,postBalances,preTokenBalances,postTokenBalances,fee}=tx.meta;
  assert(same(preTokenBalances||[],postTokenBalances||[])&&String(fee)===quote.quote.networkFeeLamports);
  const deltas=new Map([[keeper,-BigInt(fee)],[String(router),proof.expectedLamports],[String(vault),-proof.expectedLamports]]);
  assert.equal(deltas.size,3);
  for(const [n,address] of tx.transaction.message.accountKeys.entries()){
    const name=String(address);
    assert.equal(BigInt(postBalances[n])-BigInt(preBalances[n]),deltas.get(name)??0n,'Unexpected native collection movement.');
    if(name===String(vault))assert.equal(String(postBalances[n]),quote.policy.keeperFloorLamports,'Creator vault rent changed.');
    deltas.delete(name);
  }
  assert.equal(deltas.size,0);
  const code=await finalizedRewardProgramContext({connection,cluster:'devnet',programId,expectedProgramDataSha256:programDataSha256,transactionSlot:tx.slot});
  const collection={mint,signature,programId,cluster:'devnet',genesisHash:source.genesisHash,slot:tx.slot,blockTime:tx.blockTime,
    scope:'per-mint-v3',status:'collected',router:proof.router,claimId:proof.claimId.toString('hex'),collectedLamports:Number(proof.expectedLamports),
    onchainVerified:true,attribution:'mint-verified',custodyReservationId:descriptor.reservationId};
  assert(safe(collection.collectedLamports));
  return{outcome:'succeeded',transactionSlot:tx.slot,programDataContextSlot:code.programDataContextSlot,accountContextSlot:tx.slot,
    actualAuthorityDebitLamports:'0',actualWalletDebitLamports:'0',actualCustodyPayerDebits:[{payer:keeper,lamports:String(fee)}],
    nativeEvidence:{kind:'exact-pump-curve-sol-collection-v1',source,collection}};
}

export function publishCustodyPumpCollection({store,generation,original,proof}){
  return trackProcessOperation('custody-pump-collection-publication',async()=>{
    const owned=requireDevnetGenerationAdmission(generation),g=owned.policy.generation;
    generation.assertStoreBindings({store});
    assert(owned.context.custodyBootstrap&&requirePostgresStoreIdentity(store)===requirePostgresStoreIdentity(owned.store));
    const archived=requireArchivedCustodyOriginal(original,{store});
    const terminal=requireCustodyNativeTerminal(proof,{store,reservationId:archived.reservationId,messageHash:archived.messageHash,
      wireHash:archived.original.wireHash,signature:archived.original.signature});
    const evidence=terminal.nativeEvidence;
    assert(archived.quote.activeGeneration&&archived.request.adapter.kind===kind&&terminal.outcome==='succeeded'
      &&evidence?.kind==='exact-pump-curve-sol-collection-v1'&&same(evidence.source,archived.quote.nativeSource.pumpCollection));
    const {source,collection}=evidence,{mint,signature}=collection;
    const repository=requireOwnedCustodyReservationRepository(store);
    const row=await repository.read({genesisHash:g.genesisHash,authority:g.deployment.authority,reservationId:archived.reservationId});
    assert(row?.terminal?.outcome==='succeeded'&&row.terminal.proofHash===terminal.proofHash&&same(row.terminal.nativeEvidence,evidence)
      &&row.original?.signature===signature&&row.original.wireHash===terminal.wireHash);
    await generation.assertReleaseCurrent();
    const scope=requireDevnetGenerationSourceIdentity(await generation.inspectSource({source:{kind:'protected-v3-launch',mint}}));
    assert(scope.generation===generation&&scope.sourceHash===source.sourceHash&&scope.generationIdentityDigest===source.generationIdentityDigest);
    return store.update(state=>{
      assert.equal(requireOwnedCustodyReservationRepository(store),repository);
      assert.equal(hash(canonicalLaunchPolicy(state.launches[mint])),source.launchHash);
      state.collections||={};
      for(const [id,other] of Object.entries(state.collections)){
        if(id!==signature)assert(other?.signature!==signature&&other?.claimId!==collection.claimId&&other?.custodyReservationId!==archived.reservationId);
      }
      if(Object.hasOwn(state.collections,signature))assert(same(state.collections[signature],collection),'A verified collection cannot be replaced.');
      else{
        assert(same(recordedPumpCollectionPins(state,g,mint),source.pins));
        state.collections[signature]=structuredClone(collection);
      }
      return structuredClone(collection);
    });
  });
}
