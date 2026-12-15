// The public selector carries no record, amount, proof, owner, or wire.
// Only the isolated custody producer can turn this unsigned request into a
// private preparation after the ordinary fresh quote and alias reservation.
import assert from 'node:assert/strict';
import {isDeepStrictEqual as same} from 'node:util';
import {PublicKey} from '@solana/web3.js';
import {SOLANA_GENESIS} from '../solana-network.js';
import {requirePostgresStoreIdentity,requireOwnedCustodyReservationRepository} from './postgres-store.mjs';
import {custodyHash,decodeCustodyWire} from './custody-native-costs.mjs';
import {requireAutomaticRewardStoreIdentity,REWARD_LEDGER_UNCHANGED} from './automatic-reward-store.mjs';
import {requireDevnetGenerationAdmission,requireDevnetGenerationSourceIdentity} from './devnet-generation-admission.mjs';
import {communityCloseRecordIdentity} from './community-close-proof.mjs';
import {deriveCustodyCommunityIntent,isCustodyCommunityKind,previewCommunityWire,readCustodyCommunityArchive,requireCommunityCustodyPolicy} from './custody-native-community-adapter.mjs';

export {isCustodyCommunityKind};

function exact(value,names){
  assert(value&&Object.getPrototypeOf(value)===Object.prototype,'Plain community preparation object required.');
  const fields=Object.getOwnPropertyDescriptors(value);
  assert(Reflect.ownKeys(fields).length===names.length&&names.every(name=>
    fields[name]?.enumerable&&Object.hasOwn(fields[name],'value')),'Exact community preparation fields required.');
  return Object.fromEntries(names.map(name=>[name,fields[name].value]));
}

export function parseCommunityPreparation(value){
  const {kind,inputs}=exact(value,['kind','inputs']);
  assert(isCustodyCommunityKind(kind),'Unsupported community preparation kind.');
  const selected=exact(inputs,kind==='community-delivery-v1'?['mint','recipient']:['mint']);
  for(const address of Object.values(selected)){
    assert(typeof address==='string'&&new PublicKey(address).toBase58()===address,'Canonical community address required.');
  }
  return {kind,inputs:selected};
}

// Structural check for retained preparations. No current payment or lifetime
// read belongs here: an already-paid or expired original must remain readable.
export function communityPreparationSigner({kind,inputs,request,appOwner}){
  const {inputs:selector}=parseCommunityPreparation({kind,inputs});
  assert.equal(request.adapter.kind,kind);
  assert.equal(request.genesisHash,SOLANA_GENESIS.devnet);
  const {input}=request.adapter;
  assert.equal(input.mint,selector.mint);
  assert(request.sources?.length===1&&request.sources[0].kind==='protected-v3-launch'&&request.sources[0].mint===selector.mint);
  const intent=deriveCustodyCommunityIntent({request});
  for(const [name,value] of Object.entries(intent))assert.equal(request[name],value,'Retained community identity differs.');
  const {phase}=intent;
  if(phase==='deliver')assert.equal(input.leaf.recipient,selector.recipient);
  if(phase==='approve')assert.equal(input.appOwner,appOwner);
  for(const field of ['appOwner','remainderOwner']){
    if(input.record[field]!==undefined)assert.equal(input.record[field],appOwner);
  }
  assert.deepEqual(request.receivingWallets,phase==='deliver'?[selector.recipient]:phase==='close'?[appOwner]:[]);
  return phase==='approve'?appOwner:request.authority;
}

// Plain native facts only, also used to exercise real message construction
// without a resident. This never issues a generation permit or a quote.
export async function previewCommunityPreparation({kind,inputs,binding,sourceHash,programId,programDataSha256,
  appOwner,record,blockhash,lastValidBlockHeight,connection}){
  const {inputs:selector}=parseCommunityPreparation({kind,inputs});
  const {mint,recipient}=selector;
  assert.equal(binding.genesisHash,SOLANA_GENESIS.devnet);
  assert.equal(record?.mint,mint,'Stored community mint differs.');
  const input={cluster:'devnet',programId,programDataSha256,mint,blockhash,lastValidBlockHeight,record:structuredClone(record)};
  if(kind==='community-approval-v1')input.appOwner=appOwner;
  if(recipient){
    const leaf=input.record.manifest.leaves.find(row=>row.recipient===recipient);
    assert(leaf,'No eligible archived community allocation for this recipient.');
    input.leaf=structuredClone(leaf);
  }
  const request={version:1,...binding,sources:[{kind:'protected-v3-launch',mint,sourceHash}],
    receivingWallets:recipient?[recipient]:kind==='community-close-v1'?[appOwner]:[],adapter:{kind,input}};
  Object.assign(request,deriveCustodyCommunityIntent({request}));
  request.transactionBase64=await previewCommunityWire({connection,request,appOwner});
  return request;
}

export async function prepareCustodyCommunityRequest(options){
  const {store,generation,kind,inputs,blockhash,lastValidBlockHeight}=exact(options,
    ['store','generation','kind','inputs','blockhash','lastValidBlockHeight']);
  const selection=parseCommunityPreparation({kind,inputs}),{mint}=selection.inputs;
  const owned=requireDevnetGenerationAdmission(generation),{context,policy,rewardStore}=owned;
  const {connection,env}=context,{generationId,genesisHash,deployment}=policy.generation;
  const {programId,programDataSha256,authority}=deployment;
  assert(context.custodyBootstrap&&store===owned.store&&genesisHash===SOLANA_GENESIS.devnet,
    'Actual isolated community custody store and reviewed deployment required.');
  requirePostgresStoreIdentity(store);
  requireAutomaticRewardStoreIdentity(rewardStore);
  const appOwner=requireCommunityCustodyPolicy({env,deployment,kind});
  const current=async()=>{
    generation.assertStoreBindings({store,rewardStore});
    assert.equal(requireCommunityCustodyPolicy({env,deployment,kind}),appOwner);
    await generation.assertReleaseCurrent();
  };
  await current();
  const source={kind:'protected-v3-launch',mint},managed=await generation.inspectSource({source});
  const scope=requireDevnetGenerationSourceIdentity(managed);
  const {generationIdentityDigest}=generation.publicDescriptor();
  assert(scope.generation===generation&&scope.generationIdentityDigest===generationIdentityDigest&&same(scope.source,source));
  const record=(await rewardStore.read()).communityDrops?.[mint];
  assert(record&&record.creator===managed.creator&&record.tokenProgram===managed.native.tokenProgram
    &&record.snapshot?.slot>=scope.nativeSlot&&record.snapshot.blockTime>=managed.native.blockTime,
    'Original archived migration must follow this managed launch.');
  const state=await store.read(),launch=state.launches?.[mint],receipt=state.communityReserveReceipts?.[mint];
  assert(launch?.signature===managed.native.signature&&launch.creatorWallet===record.creator
    &&launch.communityAirdrop?.reservedTokens===record.reservedTokens&&receipt?.creatorWallet===record.creator
    &&receipt.signature===record.fundingSignature&&(!launch.communityReserve?.atomicWithPumpLaunch
      ||record.fundingSignature===managed.native.signature),'Managed launch reserve or funding receipt differs.');
  await readCustodyCommunityArchive({directory:env.FUNDED_COMMUNITY_SNAPSHOT_ARCHIVE_DIR,record,programDataSha256});
  const request=await previewCommunityPreparation({...selection,binding:{generationId,generationIdentityDigest,genesisHash,authority},
    sourceHash:scope.sourceHash,programId,programDataSha256,appOwner,record,blockhash,lastValidBlockHeight,connection});
  const saved=(await rewardStore.read()).communityDrops?.[mint];
  assert(saved&&communityCloseRecordIdentity(saved)===communityCloseRecordIdentity(record),'Community record changed during preparation.');
  await current();
  return request;
}
// Pure receipt extraction cannot publish. The writer below reads the terminal
// from the actual repository, never a status object provided by the caller.
export function communityOpeningReceipt({row,record}){
  const {request,quote,terminal,original,messageHash}=row;
  const {input}=request.adapter;
  assert(request.adapter.kind==='community-open-v1'&&request.family==='community'&&request.phase==='open'
    &&!input.record.openingSignature&&record.mint===input.mint&&quote.activeGeneration===true);
  const identity=communityCloseRecordIdentity(input.record);
  assert(quote.nativeSource.savedIdentity===identity
    &&communityCloseRecordIdentity({...record,openingSignature:input.record.openingSignature})===identity,
    'Saved community capture differs from the opening original.');
  assert(terminal?.outcome==='succeeded'&&terminal.reservationId===row.reservationId&&terminal.phase==='open'
    &&terminal.generationId===request.generationId&&terminal.intentHash===request.intentHash
    &&terminal.quoteHash===custodyHash(quote)&&quote.requestHash===row.requestHash&&row.requestHash===custodyHash(request),
    'Committed successful community opening required.');
  const wire=decodeCustodyWire(original.transactionBase64),evidence=terminal.nativeEvidence;
  assert(wire.signatures.length===1&&wire.signatures[0].publicKey===request.authority
    &&wire.signatures[0].signature===original.signature&&original.signature===terminal.signature
    &&wire.wireHash===original.wireHash&&wire.wireHash===terminal.wireHash
    &&[terminal.messageHash,quote.messageHash,original.messageHash,wire.messageHash,
      decodeCustodyWire(request.transactionBase64).messageHash].every(hash=>hash===messageHash),
    'Opening receipt differs from its retained original.');
  assert(evidence.phase==='open'&&evidence.messageHash===messageHash&&evidence.signature===original.signature
    &&evidence.drop===record.manifest.drop&&evidence.totalBaseUnits===record.reservedBaseUnits,
    'Opening receipt must fund the entire archived drop.');
  assert(record.openingSignature==null||record.openingSignature===original.signature,'Community opening is immutable.');
  return {mint:record.mint,signature:original.signature};
}

export async function publishCustodyCommunityOpening(options){
  const {store,generation,reservationId}=exact(options,['store','generation','reservationId']);
  const {context,policy,rewardStore,store:owner}=requireDevnetGenerationAdmission(generation);
  assert(context.custodyBootstrap&&owner===store&&typeof reservationId==='string'&&/^[a-f0-9]{64}$/.test(reservationId));
  generation.assertStoreBindings({store,rewardStore});
  requireAutomaticRewardStoreIdentity(rewardStore);
  const {genesisHash,deployment,generationId}=policy.generation;
  const {generationIdentityDigest}=generation.publicDescriptor();
  const repository=requireOwnedCustodyReservationRepository(store);
  await generation.assertReleaseCurrent();
  const row=await repository.read({reservationId,genesisHash,authority:deployment.authority});
  assert(row?.reservationId===reservationId&&row.request.generationId===generationId
    &&row.request.generationIdentityDigest===generationIdentityDigest&&row.request.genesisHash===genesisHash
    &&row.request.authority===deployment.authority&&row.request.adapter.input.programId===deployment.programId
    &&row.request.adapter.input.programDataSha256===deployment.programDataSha256,'Different community opening generation.');
  const {mint}=row.request.adapter.input;
  const ledger=await rewardStore.read(),record=ledger.communityDrops?.[mint];
  const receipt=communityOpeningReceipt({row,record});
  await readCustodyCommunityArchive({directory:context.env.FUNDED_COMMUNITY_SNAPSHOT_ARCHIVE_DIR,
    record,programDataSha256:deployment.programDataSha256});
  await generation.assertReleaseCurrent();
  await rewardStore.transaction(state=>{
    generation.assertStoreBindings({store,rewardStore});
    assert.equal(state.devnetGeneration?.generationIdentityDigest,generationIdentityDigest,'Community ledger generation changed.');
    const current=state.communityDrops?.[mint];
    communityOpeningReceipt({row,record:current});
    if(current.openingSignature===receipt.signature)return REWARD_LEDGER_UNCHANGED;
    current.openingSignature=receipt.signature;
    current.openedAt=new Date(row.terminal.recordedAt).toISOString();
  });
  await generation.assertReleaseCurrent();
  return receipt;
}
