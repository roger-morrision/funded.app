// A fixed creator or referral paired wallet prompt and private archive. Neither the saved
// intent nor a wallet approval grants custody signing, transport or budgets.
import assert from 'node:assert/strict';
import {isDeepStrictEqual as same} from 'node:util';
import {PublicKey} from '@solana/web3.js';
import {requireDevnetGenerationCustodyResident} from './devnet-generation-custody.mjs';
import {requireDevnetGenerationAdmission,requireDevnetGenerationSourceIdentity} from './devnet-generation-admission.mjs';
import * as factory from './postgres-store.mjs';
import {requireCustodyPreparationCommit} from './postgres/custody-preparations.mjs';
import {buildPairedClaimTransaction,requirePairedClaimIntent,requirePairedClaimBefore} from './paired-claim-intent.mjs';
import {verifyPairedClaimSourceEvidence} from './paired-claim-native-proof.mjs';
import {custodyHash,decodeCustodyWire,verifyCustodyNativeQuote} from './custody-native-costs.mjs';
import {requirePairedLiveCosts} from './paired-claim-costs.mjs';
import {readPairedFundingFee} from './custody-paired-source.mjs';
import {trackProcessOperation} from './process-lifecycle.mjs';

const mutations=new WeakMap(),captures=new WeakMap(),hex=v=>typeof v==='string'&&/^[a-f0-9]{64}$/.test(v);
function fundingKind(intent){
 assert(['creator','referral'].includes(intent.kind),'Only retained creator or referral paired funding is supported.');
 return 'paired-'+intent.kind+'-funding';
}
export function requireCustodyPairedWalletMutation(work){const saved=mutations.get(work);assert(saved,'Actual private paired wallet transition required.');return saved;}
const transition=(type,work)=>{mutations.set(work,type);return work;};
function exact(value,keys){
 assert(value&&Object.getPrototypeOf(value)===Object.prototype,'Exact paired wallet input required.');const d=Object.getOwnPropertyDescriptors(value);
 assert(Reflect.ownKeys(d).length===keys.length&&keys.every(k=>d[k]?.enumerable&&'value'in d[k]),'Exact paired wallet data fields required.');return Object.fromEntries(keys.map(k=>[k,d[k].value]));
}
const snap=a=>a?{owner:String(a.owner),executable:a.executable,lamports:String(a.lamports),dataBase64:Buffer.from(a.data).toString('base64')}:null;

export function createCustodyPairedWalletPreparation(options){
 const {custodyResident}=exact(options,['custodyResident']),actual=requireDevnetGenerationCustodyResident(custodyResident),{store,generation,policy,rewardStore}=actual;
 const repository=factory.requireOwnedCustodyPreparationRepository(store),paired=factory.requireOwnedPairedClaimRepository(store),owned=requireDevnetGenerationAdmission(generation),connection=owned.context.connection,g=policy.generation,descriptor=generation.publicDescriptor(),active=new Set(),owner={};let stopped=false;
 assert(owned.context.custodyBootstrap&&!owned.context.priceBootstrap,'Actual primary paired wallet owner required.');
 const binding=Object.freeze({generationId:g.generationId,generationIdentityDigest:descriptor.generationIdentityDigest,genesisHash:g.genesisHash,authority:g.deployment.authority});
 function check(){assert(!stopped,'Paired wallet preparation stopped.');assert.equal(requireDevnetGenerationCustodyResident(custodyResident),actual);assert.equal(factory.requireOwnedCustodyPreparationRepository(store),repository);assert.equal(factory.requireOwnedPairedClaimRepository(store),paired);generation.assertStoreBindings({store,rewardStore});}
 const current=async()=>{check();await custodyResident.assertCurrent();check();};
 const run=(name,work)=>{const operation=trackProcessOperation('custody-paired-wallet-'+name,work);active.add(operation);void operation.then(()=>active.delete(operation),()=>active.delete(operation));return operation;};
 const identity=intentId=>({generationId:binding.generationId,intentId});
 function retained(row){
  assert(row?.version===1&&row.kind===fundingKind(row.request.adapter.input.intent)&&same(row.binding,binding)&&hex(row.preparationId)&&hex(row.pairedIntentId),'Actual retained paired wallet preparation required.');
  const valid=requirePairedClaimIntent(row.request.adapter.input.intent),input=row.request.adapter.input,intent=input.intent;
  assert(valid.intentHash===row.pairedIntentId&&same(row.walletSigners,[intent.wallet])&&row.request.adapter.kind==='paired-phase-v1'&&input.phase==='funding','Retained fixed paired funding differs.');
  const tx=buildPairedClaimTransaction(input),wire=decodeCustodyWire(row.request.transactionBase64);
  assert(wire.signatures.length===0&&wire.message.equals(tx.serializeMessage())&&wire.messageHash===row.messageHash&&wire.message.toString('base64')===row.messageBase64&&custodyHash(row.request)===row.requestHash,'Retained paired unsigned original differs.');
  assert.deepEqual(wire.requiredSigners,[intent.wallet,binding.authority]);return row;
 }
 async function native(row){
  retained(row);await current();const r=row.request,{intent,before}=r.adapter.input;
  requirePairedLiveCosts(r.adapter.input);
  const saved=await paired.read(identity(row.pairedIntentId));check();assert(saved&&same(saved.intent,intent)&&same(saved.phases?.funding?.before,before)&&saved.phases.funding.messageHash===row.messageHash,'Actual retained paired funding original differs.');
  assert(!saved.phases.funding.signing&&!saved.phases.funding.original&&!['paid','failed','expired'].includes(saved.status),'Signed or closed paired work is original-only.');
  const inspected=await generation.inspectSource({source:{kind:'protected-v3-launch',mint:intent.mint}}),source=requireDevnetGenerationSourceIdentity(inspected);check();
  assert(source.generation===generation&&source.sourceHash===r.sources[0].sourceHash&&inspected.creator===intent.creator&&intent.preparationSlot>=source.nativeSlot,'Actual managed paired creator/source differs.');
  const names=Object.keys(before.accounts),read=await connection.getMultipleAccountsInfoAndContext(names.map(v=>new PublicKey(v)),{commitment:'finalized',minContextSlot:before.slot});check();assert(Number.isSafeInteger(read?.context?.slot)&&read.context.slot>=before.slot&&read.value?.length===names.length,'Fresh paired wallet accounts required.');
  requirePairedClaimBefore({intent,phase:'funding',before:{...before,slot:read.context.slot,accounts:Object.fromEntries(names.map((n,i)=>[n,snap(read.value[i])]))}});
  const proof=await verifyPairedClaimSourceEvidence({connection,intent,before});check();assert(proof&&proof.intentHash===row.pairedIntentId,'Actual native paired source allocation required.');
  const tx=buildPairedClaimTransaction({intent,phase:'funding',before}),fee=await readPairedFundingFee(connection,tx.compileMessage(),read.context.slot,before.networkFeeLamports);check();
  for(const rent of before.rentExempt){const value=await connection.getMinimumBalanceForRentExemption(rent.space,'finalized');check();assert(Number.isSafeInteger(value)&&String(value)===rent.lamports,'Exact native paired wallet rent required.');}
  const valid=await connection.isBlockhashValid(before.blockhash,{commitment:'finalized',minContextSlot:fee.context.slot}),height=await connection.getBlockHeight({commitment:'finalized',minContextSlot:fee.context.slot});check();assert(valid?.value===true&&Number.isSafeInteger(valid.context?.slot)&&valid.context.slot>=fee.context.slot&&Number.isSafeInteger(height)&&height<=before.lastValidBlockHeight,'Exact paired wallet lifetime unavailable.');
  await current();return row;
 }
 const publicPreparation=row=>({schemaVersion:1,preparationId:row.preparationId,kind:row.kind,messageHash:row.messageHash,unsignedTransactionBase64:row.request.transactionBase64,walletSigners:[...row.walletSigners],financialAdmission:false});
 function captured(row){retained(row);const cap=Object.freeze({});captures.set(cap,{owner,row:structuredClone(row),repository});return cap;}
 async function response(row){
  retained(row);const capture=captured(row);
  try{await native(row);return{preparation:publicPreparation(row),capture};}
  catch{return{preparation:{schemaVersion:1,preparationId:row.preparationId,kind:row.kind,messageHash:row.messageHash,walletSigners:[...row.walletSigners],status:'recovery-only',originalOnly:true,financialAdmission:false},capture};}
 }
 const prepare=value=>run('prepare',async()=>{
  check();const input=exact(value,['intentId']);assert(hex(input.intentId),'Exact retained paired intent ID required.');const saved=await paired.read(identity(input.intentId));check();assert(saved?.intent&&saved.phases?.funding,'Actual retained paired funding intent required.');
  const intent=saved.intent,valid=requirePairedClaimIntent(intent),kind=fundingKind(intent);assert.equal(valid.intentHash,input.intentId);
  for(const name of ['generationId','genesisHash','authority'])assert.equal(intent[name],binding[name]);assert.equal(intent.programId,g.deployment.programId);assert.equal(intent.programDataSha256,g.deployment.programDataSha256);
  const alias=custodyHash({domain:'custody-paired-wallet-v1',...binding,intentId:input.intentId,phase:'funding'}),prior=await repository.read({preparationId:'0'.repeat(64),aliasKeys:[alias]});check();
  if(prior.row)return response(prior.row);
  await current();const source=requireDevnetGenerationSourceIdentity(await generation.inspectSource({source:{kind:'protected-v3-launch',mint:intent.mint}})),before=saved.phases.funding.before,tx=buildPairedClaimTransaction({intent,phase:'funding',before}),transactionBase64=tx.serialize({requireAllSignatures:false,verifySignatures:false}).toString('base64'),wire=decodeCustodyWire(transactionBase64);
  const request={version:1,...binding,family:'paired',intentId:input.intentId,intentHash:input.intentId,phase:'funding',resourceKey:valid.resourceKey+':funding',sources:[{kind:'protected-v3-launch',mint:intent.mint,sourceHash:source.sourceHash}],receivingWallets:[intent.wallet],adapter:{kind:'paired-phase-v1',input:{intent:structuredClone(intent),phase:'funding',before:structuredClone(before)}},transactionBase64},requestHash=custodyHash(request),row={version:1,preparationId:custodyHash({domain:'custody-paired-wallet-preparation-v1',requestHash}),kind,pairedIntentId:input.intentId,binding,request,requestHash,messageHash:wire.messageHash,messageBase64:wire.message.toString('base64'),walletSigners:[intent.wallet]};
  assert.equal(saved.phases.funding.messageHash,wire.messageHash);await native(row);
  const committed=await repository.transact({preparationId:row.preparationId,aliasKeys:[alias]},transition('prepare',({row:old,databaseNow})=>{if(old){retained(old);assert(same(old.request,row.request),'Concurrent paired preparation differs.');return{row:old};}return{row:{...row,createdAt:new Date(databaseNow).toISOString()}};})),stored=requireCustodyPreparationCommit(committed.receipt,repository).row;
  return response(stored);
 });
 function capture(value){const saved=captures.get(value);assert(saved?.owner===owner&&saved.repository===repository,'Actual private paired wallet capture required.');return saved;}
 const submitWallet=value=>run('archive',async()=>{
  const input=exact(value,['capture','walletTransactionBase64']),saved=capture(input.capture),row=saved.row,wire=decodeCustodyWire(input.walletTransactionBase64),unsigned=decodeCustodyWire(row.request.transactionBase64);
  assert(wire.message.equals(unsigned.message)&&same(wire.requiredSigners,unsigned.requiredSigners),'Exact saved wallet message and signer inventory required.');
  assert(wire.signatures.length===1&&wire.signatures[0].publicKey===row.walletSigners[0],'Exact wallet-only contribution required; custody signatures refused.');
  const partial={version:1,preparationId:row.preparationId,publicKey:row.walletSigners[0],signature:wire.signatures[0].signature,walletTransactionBase64:input.walletTransactionBase64,messageHash:wire.messageHash,wireHash:wire.wireHash};
  // Use the writer captured before the prompt. No new eligibility, source,
  // release or generation reads may precede retaining a valid late reply.
  const result=await repository.transact({preparationId:row.preparationId},transition('wallet-archive',({row:current})=>{assert(same(current,row),'Captured wallet preparation changed.');return{row:current,partial};})),archived=requireCustodyPreparationCommit(result.receipt,repository);
  assert(archived.partials.some(p=>same(p,partial)),'Exact wallet contribution readback required.');
  try{await native(row);return{schemaVersion:1,preparationId:row.preparationId,status:'wallet-archived',financialAdmission:false};}catch{return{schemaVersion:1,preparationId:row.preparationId,status:'recovery-only',originalOnly:true,financialAdmission:false};}
 });
 const resolveForReservation=value=>run('resolve',async()=>{
  check();const input=exact(value,['capture']),saved=capture(input.capture),stored=await repository.read({preparationId:saved.row.preparationId});retained(stored.row);assert(same(stored.row,saved.row)&&stored.partials.length===1,'Actual retained wallet approval required.');await native(saved.row);
  const request={...structuredClone(saved.row.request),transactionBase64:stored.partials[0].walletTransactionBase64},quote=await verifyCustodyNativeQuote({store,generation,request});assert(quote,'Fresh fixed native quote required after wallet archive.');await current();return{request,quote};
 });
 // Restore the original capture without re-running eligibility before archive.
 const restore=value=>run('restore',async()=>{
  const {preparationId}=exact(value,['preparationId']);assert(hex(preparationId));check();
  const {row,partials}=await repository.read({preparationId});retained(row);
  assert.equal(row.preparationId,preparationId);
  return{capture:captured(row),row,archived:partials.length>0};
 });
 return Object.freeze({prepare,submitWallet,resolveForReservation,restore,stop(){stopped=true;},async drain(){while(active.size)await Promise.allSettled([...active]);}});
}
