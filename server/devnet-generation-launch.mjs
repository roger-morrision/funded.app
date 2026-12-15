import assert from 'node:assert/strict';
import {requireStandardAgencyPublication} from './custody-launch-publication.mjs';
import {verifyPromotionBurnReceipt} from './custody-launch-promotion-setup.mjs';
import {randomUUID} from 'node:crypto';
import {isDeepStrictEqual} from 'node:util';
import {PublicKey} from '@solana/web3.js';
import {bondingCurvePda,PUMP_SDK,PUMP_PROGRAM_ID} from '@pump-fun/pump-sdk';
import {NATIVE_MINT} from '@solana/spl-token';
import nacl from 'tweetnacl';
import bs58 from 'bs58';
import {deriveMintRouterV3,deriveMintPolicyV3,deriveCommunityRewardVaultV3} from '../mint-router-v3.js';
import {deriveAgencyPolicyV3} from '../agency-mint-router-v3.js';
import {developerLockAddresses} from '../developer-token-lock.js';
import {rewardAddresses} from './automatic-reward-chain.mjs';
import {parseSignedMetadata} from './devnet-metadata.mjs';
import {metadataStatementHash} from '../atomic-launch-authorization.js';
import {metadataStatement} from '../devnet-metadata.js';
import {canonicalLaunchPolicy,launchPolicyStatement} from '../launch-policy-auth.js';
import {verifyPumpLaunch,readPumpCreateEvent} from './launch-verification.mjs';
import {registeredLaunchMetadata} from './launch-registration-metadata.mjs';
import {verifyV3LaunchRouterReadiness} from './v3-launch-readiness.mjs';
import {readProgramDataEvidence} from './program-data-evidence.mjs';
import {verifyAtomicLaunchAuthorization} from './atomic-launch-receipt.mjs';
import {generationMintIntentStatement} from '../src/features/shared/devnet-generation-intent.js';
import {configuredDevnetProgram} from '../configured-devnet-program.js';
import {devnetGenerationDigest,devnetGenerationDigests} from './devnet-generation-policy.mjs';
import {verifyDevnetGenerationNativeContext} from './devnet-generation-admission.mjs';
import {requireDevnetGenerationRegistryContext,requireMutableDevnetGenerationContext,assertDevnetGenerationReleaseCurrent,assertDevnetGenerationStateCurrent} from './devnet-generation-registry.mjs';
import {requireOwnedPostgresGenerationState,requirePostgresStoreIsolation} from './postgres-store.mjs';
import {requireDevnetGenerationPriceBootstrap} from './devnet-generation-price.mjs';
const preparedRows=new WeakSet(),creations=new WeakMap(),inspections=new WeakMap(),preparationInspections=new WeakMap(),sourceInsertions=new WeakMap();
const fail=message=>{throw Object.assign(new Error(`Devnet launch source ${message}.`),{status:503,code:'DEVNET_GENERATION_LAUNCH_SOURCE_REQUIRED'});};
function key(value){try{const result=new PublicKey(value);if(typeof value!=='string'||String(result)!==value||result.equals(PublicKey.default))fail('key is invalid');return result;}catch{fail('key is invalid');}}
const freeze=value=>{if(value&&typeof value==='object'){for(const child of Object.values(value))freeze(child);Object.freeze(value);}return value;};
export function requireGenerationLaunchPreparationRow(row){assert(preparedRows.has(row),'Actual native launch preparation insertion required.');}
export function requireGenerationLaunchInspection(value,context){const saved=inspections.get(value);if(!saved||saved.context!==context)fail('requires actual native inspection');return saved;}
export function requireGenerationPreparationInspection(value,context){const saved=preparationInspections.get(value);if(!saved||saved.context!==context)fail('requires actual preparation inspection');return saved;}
export function requireGenerationLaunchSourceInsertion({state,key,row,before}){
 const saved=sourceInsertions.get(row);if(!saved||saved.state!==state||saved.key!==key)fail('requires exact private native producer provenance');requireOwnedPostgresGenerationState(state,saved.context.store);
 const bucket=row.key.kind==='plain-pair-launch'?'pairLaunches':'launches';if(before.get(bucket).has(row.key.mint)||state[bucket]?.[row.key.mint]!==saved.record||!isDeepStrictEqual(row,saved.source)||!isDeepStrictEqual(saved.record,saved.recordSnapshot))fail('requires same-transaction original launch record and native source');
}
export function createGenerationLaunchAdmission({context}){
 requireDevnetGenerationRegistryContext(context);const {policy,store,connection}=context,g=policy.generation,digests=devnetGenerationDigests(policy),binding=freeze({version:1,generationId:g.generationId,generationIdentityDigest:digests.generationIdentityDigest});
 const descriptor=Object.freeze({version:1,cluster:'devnet',generationId:g.generationId,generationIdentityDigest:digests.generationIdentityDigest,baselineSlot:g.baseline.slot});
 function nativeConnection(minContextSlot){const result=Object.create(connection);result.getAccountInfo=async address=>{const read=await connection.getMultipleAccountsInfoAndContext([address],{commitment:'finalized',minContextSlot});if(!Number.isSafeInteger(read?.context?.slot)||read.context.slot<minContextSlot||!Array.isArray(read.value)||read.value.length!==1)fail('native account context is stale or malformed');return read.value[0];};return result;}
 function addresses(mint,creator){
  const program=g.deployment.programId,authority=g.deployment.authority;
  return [...new Map([mint,bondingCurvePda(mint),deriveMintRouterV3(program,mint).address,deriveMintPolicyV3(program,mint).address,deriveAgencyPolicyV3(program,mint).address,deriveCommunityRewardVaultV3(program,mint,authority),rewardAddresses({programId:program,authority,mint}).vault,developerLockAddresses({programId:program,mint,creator}).lock].map(address=>[String(address),address])).values()];
 }
 const publicPreparation=row=>freeze({version:1,preparationId:row.id,mint:row.mint,creator:row.creator,kind:row.kind,binding:structuredClone(row.binding),metadataStatementHash:row.metadataStatementHash,financialAdmission:false,signingAllowed:false,transportAllowed:false});
 function preparation(state,mint,kind){
  const registry=assertDevnetGenerationStateCurrent(context,state),row=state.devnetGenerationLaunchPreparations?.[mint];
  if(!row||!isDeepStrictEqual(row.binding,binding)||row.mint!==mint||row.kind!==kind||g.quarantine.managedSourceMints.includes(mint)||g.quarantine.closedQaSourceMints.includes(mint))fail('persisted new-mint preparation is unavailable');
  if(!registry.releases.some(release=>release.digest===row.createdUnderRuntimeReleaseDigest))fail('preparation original release is unavailable');
  if(!Number.isSafeInteger(row.absence?.slot)||row.absence.slot<g.baseline.slot||!isDeepStrictEqual(row.absence.addresses,addresses(key(mint),key(row.creator)).map(String)))fail('native absence identity differs');
  const expected=generationMintIntentStatement({descriptor,mint,creator:row.creator,kind,metadataStatementHash:row.metadataStatementHash}),sig=Buffer.from(row.mintIntentSignature,'base64');
  if(row.statement!==expected||row.intentHash!==devnetGenerationDigest(expected)||sig.length!==64||sig.toString('base64')!==row.mintIntentSignature||!nacl.sign.detached.verify(new TextEncoder().encode(expected),sig,key(mint).toBytes()))fail('persisted mint possession differs');
  const auth=row.creatorAuthorization,authSignature=auth?.kind==='mint-launch-v1'?Buffer.from(auth.signature,'base64'):bs58.decode(auth?.signature||'');
  if(!['mint-launch-v1','wallet-metadata-v1'].includes(auth?.kind)||authSignature.length!==64||!nacl.sign.detached.verify(new TextEncoder().encode(metadataStatement(auth.record)),authSignature,key(auth.kind==='mint-launch-v1'?mint:row.creator).toBytes()))fail('persisted creator authorization differs');
  return row;
 }
 async function verifyCreation({mint,signature,expectedKind}={}){
  mint=String(key(mint));if(!['protected-v3-launch','plain-pair-launch'].includes(expectedKind))fail('typed launch kind is invalid');
  let sig;try{sig=bs58.decode(signature);}catch{fail('native creation signature is invalid');}if(sig.length!==64||bs58.encode(sig)!==signature)fail('native creation signature is invalid');
  await assertDevnetGenerationReleaseCurrent(context);const state=await store.read(),row=structuredClone(preparation(state,mint,expectedKind));
  if(await metadataStatementHash(row.creatorAuthorization.record)!==row.metadataStatementHash)fail('persisted metadata authorization hash differs');
  return proveCreation({row,mint,signature,expectedKind,minimumSlot:row.absence.slot});
 }
 async function proveCreation({row,mint,signature,expectedKind,minimumSlot}){
  const [statusResult,transaction]=await Promise.all([connection.getSignatureStatuses([signature],{searchTransactionHistory:true}),connection.getTransaction(signature,{commitment:'finalized',maxSupportedTransactionVersion:1})]),status=statusResult?.value?.[0];
  if(!status||status.confirmationStatus!=='finalized'||status.err!==null||!transaction||transaction.meta?.err!==null||transaction.transaction?.signatures?.[0]!==signature||!Number.isSafeInteger(transaction.slot)||transaction.slot<=minimumSlot||transaction.slot<=g.baseline.slot||status.slot!==transaction.slot)fail('creation is not a new finalized native original');
  const message=transaction.transaction.message,keys=(message.staticAccountKeys||message.accountKeys||[]).map(value=>new PublicKey(value.pubkey||value)),count=message.header?.numRequiredSignatures,signatures=transaction.transaction.signatures;
  if(!Number.isSafeInteger(count)||count<2||String(keys[0])!==row.creator||!keys.slice(0,count).some(value=>String(value)===mint)||typeof message.serialize!=='function'||signatures.length!==count)fail('native creator and mint signer binding differs');
  const bytes=message.serialize();for(let i=0;i<count;i++){let signed;try{signed=bs58.decode(signatures[i]);}catch{fail('native transaction signature is invalid');}if(signed.length!==64||!nacl.sign.detached.verify(bytes,signed,keys[i].toBytes()))fail('native transaction signature is invalid');}
  await verifyDevnetGenerationNativeContext({policy,connection,minContextSlot:transaction.slot});
  const proofConnection=nativeConnection(transaction.slot);proofConnection.getTransaction=async requested=>requested===signature?transaction:null;
  const original=await verifyPumpLaunch({connection:proofConnection,mint,signature,commitment:'finalized',cluster:'devnet'}),{onchainVerifiedAt,...proof}=original;
  if(proof.feePayer!==row.creator||proof.creator!==(expectedKind==='protected-v3-launch'?String(deriveMintRouterV3(g.deployment.programId,mint).address):row.creator))fail('native Pump creator/payer differs');
  const createEvent=readPumpCreateEvent(transaction.meta.logMessages);if(String(createEvent?.user)!==row.creator||String(createEvent.tokenProgram)!==proof.tokenProgram)fail('native Pump user/token program differs');
  if(expectedKind==='plain-pair-launch'){
   const event=readPumpCreateEvent(transaction.meta.logMessages),account=await proofConnection.getAccountInfo(bondingCurvePda(key(mint))),curve=account?.owner?.equals(PUMP_PROGRAM_ID)&&account.executable===false?PUMP_SDK.decodeBondingCurveNullable(account):null;
   const quote=value=>!value||value.equals(PublicKey.default)?String(NATIVE_MINT):String(value);
   if(!curve||quote(curve.quoteMint)!==quote(event.quoteMint))fail('native pair curve quote differs from creation');proof.quoteMint=quote(event.quoteMint);
  }
  const metadata=await store.readMetadata(mint);if(!metadata||await metadataStatementHash(metadata)!==row.metadataStatementHash)fail('native metadata is not the prepared signed original');
  await registeredLaunchMetadata({proof,record:metadata,inputUri:proof.uri,cluster:'devnet'});await assertDevnetGenerationReleaseCurrent(context);
  const handle=Object.freeze({}),saved={context,row,proof:freeze(proof),transaction,metadata,validatedPolicies:new Map(),promotionReceipts:new Map()};creations.set(handle,saved);return Object.freeze({creation:handle,proof:saved.proof});
 }
 function creation(value){const saved=creations.get(value);if(!saved||saved.context!==context)fail('requires a private native creation proof');return saved;}
 function pairTerms(record){return Object.fromEntries(['chain','cluster','genesisHash','mint','signature','slot','feePayer','creator','name','symbol','uri','createdTimestamp','blockTime','tokenProgram','quoteMint'].map(name=>[name,record?.[name]]));}
 async function verifyPolicy({creation:value,record}={}){
  const saved=creation(value),{proof,row}=saved;
  if(row.kind==='plain-pair-launch'){if(!isDeepStrictEqual(pairTerms(record),pairTerms(proof)))fail('plain pair registration differs from native creation');await assertDevnetGenerationReleaseCurrent(context);const hash=devnetGenerationDigest(pairTerms(record));saved.validatedPolicies.set(hash,'plain-pair-launch');return Object.freeze({pairLaunchHash:hash});}
  const terms=canonicalLaunchPolicy(record),statement=launchPolicyStatement(record);
  if(record.policyStatement!==undefined&&record.policyStatement!==statement||terms.cluster!=='devnet'||terms.mint!==row.mint||terms.creatorWallet!==row.creator||terms.transaction!==proof.signature||terms.feeRouterProgramId!==g.deployment.programId||terms.feeRouterInitialAuthority!==g.deployment.authority||terms.feeRouter!==proof.creator||record.metadataUri!==proof.uri)fail('signed registration policy differs from native creation');
  if(record.policyAuthorization){await verifyAtomicLaunchAuthorization({transaction:saved.transaction,signature:proof.signature,policy:record,metadata:saved.metadata,authorization:record.policyAuthorization,programId:g.deployment.programId,cluster:'devnet',enabled:configuredDevnetProgram('devnet',g.deployment.programId)?.atomicLaunchV1===true});}
  else{if(row.creatorAuthorization?.kind==='mint-launch-v1')fail('mint metadata requires its atomic creator commitment');let signature;try{signature=bs58.decode(record.policySignature);}catch{fail('creator policy signature is invalid');}if(signature.length!==64||!nacl.sign.detached.verify(new TextEncoder().encode(statement),signature,key(row.creator).toBytes()))fail('creator policy signature is invalid');}
  let promotionReceiptHash;
  if(terms.promotion){
   if(!terms.marketingAgency||terms.solClaimPercent!==0||terms.xUserId||terms.developerLockSeconds!==undefined)fail('promotion requires dedicated agency terms');
   const receipt=record.creatorLaunchBurn?.receipt;
   verifyPromotionBurnReceipt({transaction:saved.transaction,terms,...(receipt===undefined?{}:{receipt,record})});
   if(receipt!==undefined){
    const expected={generationId:g.generationId,generationIdentityDigest:digests.generationIdentityDigest,genesisHash:g.genesisHash,programId:g.deployment.programId,programDataSha256:g.deployment.programDataSha256,authority:g.deployment.authority,runtimeReleaseDigest:digests.runtimeReleaseDigest};
    if(!isDeepStrictEqual(receipt.binding,expected)||row.createdUnderRuntimeReleaseDigest!==undefined&&row.createdUnderRuntimeReleaseDigest!==digests.runtimeReleaseDigest)fail('promotion original release differs; explicit migration required');
    promotionReceiptHash=devnetGenerationDigest(receipt);
   }
  }
  await verifyDevnetGenerationNativeContext({policy,connection,minContextSlot:proof.slot});
  const readiness=await verifyV3LaunchRouterReadiness({connection:nativeConnection(proof.slot),readEvidence:(reader,program)=>readProgramDataEvidence(reader,program,{cluster:'devnet',rpcUrl:''}),programId:g.deployment.programId,expectedProgramDataSha256:g.deployment.programDataSha256,cluster:'devnet',mint:row.mint,creatorWallet:row.creator,initialAuthority:g.deployment.authority,split:terms.protocolSplit,directedShares:terms,requireProtectedPolicy:true,agencySelection:terms.marketingAgency||null});
  if(!readiness.ready)fail('native immutable protected router policy differs');await assertDevnetGenerationReleaseCurrent(context);
  const hash=devnetGenerationDigest(terms);saved.validatedPolicies.set(hash,statement);if(terms.promotion)saved.promotionReceipts.set(hash,promotionReceiptHash);return Object.freeze({launchPolicyHash:hash});
 }
 function registeredSource(saved,record,kind){
  const {row,proof}=saved;if(kind!==row.kind||record?.mint!==row.mint||record.signature!==proof.signature)fail('registration differs from original preparation');
  const plain=kind==='plain-pair-launch',policyHash=devnetGenerationDigest(plain?pairTerms(record):canonicalLaunchPolicy(record));if(saved.validatedPolicies.get(policyHash)!==(plain?'plain-pair-launch':launchPolicyStatement(record)))fail('native validated persisted launch policy required');
  const promotion=!plain&&canonicalLaunchPolicy(record).promotion,promotionReceiptHash=promotion?saved.promotionReceipts.get(policyHash):undefined;
  if(promotion&&(!promotionReceiptHash||promotionReceiptHash!==devnetGenerationDigest(record.creatorLaunchBurn?.receipt)))fail('promotion requires its exact native verified public receipt');
  const source={version:1,key:{kind,mint:row.mint},binding,native:{signature:proof.signature,slot:proof.slot,blockTime:proof.blockTime,tokenProgram:proof.tokenProgram,...(plain?{quoteMint:proof.quoteMint}:{})},creator:row.creator,preparationId:row.id,metadataStatementHash:row.metadataStatementHash,[plain?'pairLaunchHash':'launchPolicyHash']:policyHash,createdUnderRuntimeReleaseDigest:row.createdUnderRuntimeReleaseDigest,...(promotion?{promotionReceiptHash}:{})};source.sourceHash=devnetGenerationDigest(source);
  return source;
 }
 function bind(state,{creation:value,record,kind}={}){
  requireMutableDevnetGenerationContext(context);
  const saved=creation(value),{row}=saved;
  if(kind==='protected-v3-launch'&&record?.marketingAgency)requireStandardAgencyPublication(record,context,value);
  requireOwnedPostgresGenerationState(state,store);assertDevnetGenerationStateCurrent(context,state);if(!isDeepStrictEqual(preparation(state,row.mint,kind),row)||!isDeepStrictEqual((kind==='plain-pair-launch'?state.pairLaunches:state.launches)?.[row.mint],record))fail('registration differs from saved original');const source=registeredSource(saved,record,kind);
  const id=kind+':'+row.mint,prior=state.devnetGenerationSources?.[id];if(prior&&!isDeepStrictEqual(prior,source))fail('immutable launch membership differs');state.devnetGenerationSources||={};const inserted=structuredClone(source);sourceInsertions.set(inserted,{context,state,key:id,record,recordSnapshot:structuredClone(record),source:structuredClone(source)});state.devnetGenerationSources[id]=inserted;return source;
 }
 // The app SQL view deliberately omits authorization bytes, absence addresses
 // and release history from preparation rows. Reconstruct the published source
 // from the sealed digest and verified public event. This never prepares a mint
 // or supplies a private creation capability to the caller.
 async function inspectPublished(state,stored,record){
  const registry=assertDevnetGenerationStateCurrent(context,state),mint=record.mint,row=state.devnetGenerationLaunchPreparations?.[mint];
  if(!row||row.mint!==mint||row.kind!=='protected-v3-launch'||!record.marketingAgency||record.policyAuthorization||row.creator!==record.creatorWallet
    ||!isDeepStrictEqual(row.binding,binding)||!isDeepStrictEqual(stored.binding,binding)||stored.native.signature!==record.signature
    ||g.quarantine.managedSourceMints.includes(mint)||g.quarantine.closedQaSourceMints.includes(mint))fail('public launch projection differs');
  const checked=await proveCreation({row,mint,signature:stored.native.signature,expectedKind:row.kind,minimumSlot:g.baseline.slot});
  if(checked.proof.slot!==stored.native.slot||Object.keys(checked.proof).some(k=>!isDeepStrictEqual(checked.proof[k],record[k])))fail('published launch native receipt differs');
  await verifyPolicy({creation:checked.creation,record});
  const saved=creation(checked.creation);
  for(const release of registry.releases){
   if(canonicalLaunchPolicy(record).promotion&&release.digest!==digests.runtimeReleaseDigest)continue;
   const expected=registeredSource({...saved,row:{...row,createdUnderRuntimeReleaseDigest:release.digest}},record,row.kind);
   if(expected.sourceHash===stored.sourceHash)return expected;
  }
  fail('published launch source digest differs from sealed generation evidence');
 }
 async function inspect({source}={}){
  if(!source||Object.keys(source).sort().join('|')!=='kind|mint'||!['protected-v3-launch','plain-pair-launch'].includes(source.kind))fail('unsupported typed launch source');const mint=String(key(source.mint)),id=source.kind+':'+mint,state=await store.read(),bucket=source.kind==='plain-pair-launch'?'pairLaunches':'launches',stored=state.devnetGenerationSources?.[id],record=state[bucket]?.[mint];if(!stored||!record||!isDeepStrictEqual(stored.key,source))fail('persisted native launch membership is unavailable');
  let verified=stored;
  if(!context.custodyBootstrap&&!context.residentBootstrap&&source.kind==='protected-v3-launch'&&record.marketingAgency){
   // Both projections omit private authorization bytes. A PRICE reader must
   // still be the registered, current writer, never a primary or app substitute.
   await assertDevnetGenerationReleaseCurrent(context);
   if(context.priceBootstrap){
    const price=requireDevnetGenerationPriceBootstrap(context.priceBootstrap),isolated=requirePostgresStoreIsolation(store);
    assert(price.component==='custody'&&price.connection===connection&&price.rewardStore===context.rewardStore&&
     isolated.component==='custody'&&isolated.policy===policy&&price.policy===policy&&price.env===context.env,'Actual independent PRICE projection required.');
   }
   verified=await inspectPublished(state,stored,record);
  }else{
   const checked=await verifyCreation({mint,signature:stored.native.signature,expectedKind:source.kind});await verifyPolicy({creation:checked.creation,record});const expected=registeredSource(creation(checked.creation),record,source.kind);if(!isDeepStrictEqual(stored,expected))fail('persisted launch evidence differs from native original');
  }
  const latest=await store.read();assertDevnetGenerationStateCurrent(context,latest);if(!isDeepStrictEqual(latest.devnetGenerationSources?.[id],stored)||!isDeepStrictEqual(latest[bucket]?.[mint],record))fail('launch membership changed during inspection');const result=freeze(structuredClone(verified));inspections.set(result,{context});return result;
 }
 async function prepare(request={}){
  requireMutableDevnetGenerationContext(context);
  const fields=['mint','creator','kind','metadataStatementHash','mintIntentSignature','creatorAuthorization','serviceQuoteId'];
  if(!request||Object.keys(request).some(name=>!fields.includes(name)))fail('preparation schema is invalid');
  const mint=key(request.mint),creator=key(request.creator);if(mint.equals(creator)||!['protected-v3-launch','plain-pair-launch'].includes(request.kind))fail('mint/caller/kind is invalid');
  if(g.quarantine.managedSourceMints.includes(String(mint))||g.quarantine.closedQaSourceMints.includes(String(mint)))fail('retired or closed testing source cannot be prepared');
  const metadata=parseSignedMetadata(request.creatorAuthorization,{cluster:'devnet',atomicLaunchEnabled:configuredDevnetProgram('devnet',g.deployment.programId)?.atomicLaunchV1===true}).record;
  const hash=await metadataStatementHash(metadata);if(metadata.mint!==String(mint)||metadata.creatorWallet!==String(creator)||hash!==request.metadataStatementHash)fail('signed metadata caller/mint/hash differs');
  const statement=generationMintIntentStatement({descriptor,mint:String(mint),creator:String(creator),kind:request.kind,metadataStatementHash:hash}),signature=Buffer.from(String(request.mintIntentSignature||''),'base64');
  if(signature.length!==64||signature.toString('base64')!==request.mintIntentSignature||!nacl.sign.detached.verify(new TextEncoder().encode(statement),signature,mint.toBytes()))fail('mint possession signature is invalid');
  await assertDevnetGenerationReleaseCurrent(context);const intentHash=devnetGenerationDigest(statement),snapshot=await store.read(),prior=snapshot.devnetGenerationLaunchPreparations?.[String(mint)];
  if(prior){if(prior.intentHash!==intentHash||prior.binding.generationIdentityDigest!==binding.generationIdentityDigest)fail('immutable preparation differs');return publicPreparation(prior);}
  const native=await verifyDevnetGenerationNativeContext({policy,connection}),keys=addresses(mint,creator),absence=await connection.getMultipleAccountsInfoAndContext(keys,{commitment:'finalized',minContextSlot:Math.max(native.slot,g.baseline.slot)});
  if(!Number.isSafeInteger(absence?.context?.slot)||absence.context.slot<native.slot||!Array.isArray(absence.value)||absence.value.length!==keys.length||absence.value.some(account=>account!==null))fail('new mint or per-source setup accounts are not absent in one finalized context');
  await assertDevnetGenerationReleaseCurrent(context);
  const row=freeze({version:1,id:randomUUID(),mint:String(mint),creator:String(creator),kind:request.kind,binding,intentHash,metadataStatementHash:hash,mintIntentSignature:request.mintIntentSignature,statement,creatorAuthorization:{record:metadata,...(request.creatorAuthorization.authorization?{kind:'mint-launch-v1',signature:request.creatorAuthorization.authorization.signature}:{kind:'wallet-metadata-v1',signature:request.creatorAuthorization.signature})},absence:{slot:absence.context.slot,addresses:keys.map(String)},createdUnderRuntimeReleaseDigest:digests.runtimeReleaseDigest});preparedRows.add(row);
  const saved=await store.update(state=>{assertDevnetGenerationStateCurrent(context,state);state.devnetGenerationLaunchPreparations||={};const existing=state.devnetGenerationLaunchPreparations[String(mint)];if(existing){if(existing.intentHash!==intentHash)fail('concurrent preparation differs');return existing;}state.devnetGenerationLaunchPreparations[String(mint)]=row;return row;});
  return publicPreparation(saved);
 }
 async function inspectPreparation({mint,preparationId}={}){await assertDevnetGenerationReleaseCurrent(context);const state=await store.read(),row=preparation(state,String(key(mint)),state.devnetGenerationLaunchPreparations?.[mint]?.kind);if(row.id!==preparationId||await metadataStatementHash(row.creatorAuthorization.record)!==row.metadataStatementHash)fail('preparation identity differs');const result=freeze(structuredClone(row));preparationInspections.set(result,{context});return result;}
 async function filterLaunchRows(rows,{kind='protected-v3-launch'}={}){
  if(!Array.isArray(rows)||!['protected-v3-launch','plain-pair-launch'].includes(kind))fail('candidate selection schema is invalid');await assertDevnetGenerationReleaseCurrent(context);const state=await store.read();assertDevnetGenerationStateCurrent(context,state);const accepted=new Set();
  for(const row of rows){const mint=String(key(typeof row==='string'?row:row?.mint));if(g.quarantine.managedSourceMints.includes(mint)||g.quarantine.closedQaSourceMints.includes(mint)||!state.devnetGenerationSources?.[kind+':'+mint])continue;if(!accepted.has(mint)){await inspect({source:{kind,mint}});accepted.add(mint);}}
  await assertDevnetGenerationReleaseCurrent(context);return rows.filter(row=>accepted.has(typeof row==='string'?row:row.mint));
 }
 return Object.freeze({prepareLaunch:prepare,inspectLaunchPreparation:inspectPreparation,filterLaunchRows,verifyNativeCreation:verifyCreation,verifyRegistrationPolicy:verifyPolicy,bindRegisteredSource:bind,inspectSource:inspect});
}
