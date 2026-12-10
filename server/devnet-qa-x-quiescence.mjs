// Private native evidence for selected-source isolation. No admission is granted
// by a JSON label, copied object, HTTP result or caller-supplied verifier.
import assert from 'node:assert/strict';
import {createHash} from 'node:crypto';
import {Transaction} from '@solana/web3.js';
import {xWalletContext,xWalletStageTransaction,inspectXWalletStage,requireXWalletOriginal,verifyXWalletReceipt} from './x-wallet-reward-proof.mjs';
import {assertXPrefundingContext,xPrefundingStageTransaction,inspectXPrefundingStage,requireXPrefundingOriginal,verifyXPrefundingReceipt} from './x-wallet-prefund-proof.mjs';
import {verifyWalletPaidClaim} from './wallet-paid-claim.mjs';
import {expiryObjectHash} from './reward-expiry-attempt.mjs';
import {allocationAuditHash} from './allocation-audit-hash.mjs';
import {xClaimFundingFees,xClaimSourceHash} from './x-wallet-claim-source.mjs';
import {loadFinalizedV3RewardFunding} from './v3-reward-funding-proof.mjs';

const intents=new WeakMap(),originals=new WeakMap(),quiescence=new WeakMap(),digest=b=>createHash('sha256').update(b).digest('hex');
const copy=v=>structuredClone(v),hex=v=>typeof v==='string'&&/^[a-f0-9]{64}$/.test(v);
function native({context,plan,phase,blockhash}){
  if(context?.schema==='x-unfunded-wallet-fee-context-v1'){
    assertXPrefundingContext(context);
    const transaction=xPrefundingStageTransaction({context,phase,blockhash});
    assert(inspectXPrefundingStage(transaction,{context}).phase===phase);
    return{mint:context.intent.mint,transaction};
  }
  assert.deepEqual(xWalletContext(plan,context),context,'Immutable native X context differs.');
  const transaction=xWalletStageTransaction({plan,context,phase,blockhash});
  assert(inspectXWalletStage(transaction,{plan,context}).phase===phase);
  return{mint:plan.mint,transaction};
}
export function createQaXActorIntent({context,phase,plan=null,request=null,walletSignedTransaction=null,original=null}){
  const expected=native({context,plan,phase,blockhash:context?.programId}),templateHash=digest(expected.transaction.serializeMessage());
  const nativeBinding={version:1,stage:'draft',contextHash:context.hash,phase,programId:context.programId,programDataSha256:context.programDataSha256,
    authority:context.authority,wallet:context.wallet,templateHash,requestHash:null,messageHash:null,walletSignedWireHash:null,signature:null,wireHash:null};
  assert(hex(context.hash)&&hex(context.programDataSha256));
  if(request!==null||walletSignedTransaction!==null){
    assert(request&&typeof request.transaction==='string'&&request.mode==='x-recipient-wallet-v1'&&request.phase===phase&&request.quotedNetworkFeeLamports==='10000'
      &&/^[1-9][0-9]*$/.test(request.authorityAccountRentLamports),'The actual X wallet approval request is required.');
    const fee=Number(request.quotedNetworkFeeLamports),rent=Number(request.authorityAccountRentLamports);assert(Number.isSafeInteger(rent));
    assert.equal(request.walletApprovalId,expiryObjectHash({contextHash:context.hash,phase,transaction:request.transaction,feeLamports:fee,rentLamports:rent}),'X approval request identity differs.');
    const draft=Transaction.from(Buffer.from(request.transaction,'base64'));
    assert(draft.signatures.every(s=>s.signature===null),'The approval request must retain its unsigned message.');
    const inspected=context.schema==='x-unfunded-wallet-fee-context-v1'?inspectXPrefundingStage(draft,{context}):inspectXWalletStage(draft,{plan,context});
    assert.equal(inspected.phase,phase);
    const transaction=verifyWalletPaidClaim({signedTransaction:walletSignedTransaction,instructions:expected.transaction.instructions,wallet:context.wallet,authority:context.authority});
    Object.assign(nativeBinding,{stage:'sign',requestHash:expiryObjectHash(copy(request)),messageHash:digest(transaction.serializeMessage()),walletSignedWireHash:digest(Buffer.from(walletSignedTransaction,'base64'))});
    if(original!==null){
      const saved=context.schema==='x-unfunded-wallet-fee-context-v1'?requireXPrefundingOriginal(original,{context}):requireXWalletOriginal(original,{context,plan});
      assert(saved.phase===phase&&Buffer.from(saved.message).equals(transaction.serializeMessage())&&saved.transaction.signatures[0].signature.equals(transaction.signatures[0].signature),'The actual signed original differs from its retained wallet approval.');
      Object.assign(nativeBinding,{stage:'transport',signature:saved.signature,wireHash:digest(Buffer.from(original.transactionBase64,'base64'))});
    }
  }
  assert(original===null||nativeBinding.stage==='transport','A full original requires its actual wallet approval.');
  const intentHash=expiryObjectHash({version:4,mint:expected.mint,contextHash:context.hash,phase,templateHash}),value={actor:'x-wallet',mint:expected.mint,
    key:'x:'+context.hash+':'+phase,intentHash,nativeBinding};
  const token=Object.freeze({});intents.set(token,copy(value));return token;
}
export function requireQaXActorIntent(token){const value=intents.get(token);assert(value,'Actual native X actor intent required.');return Object.freeze(copy(value));}
export function requireQaXOriginalProof(token,{actor}={}){const value=originals.get(token);assert(value&&value.actor===actor,'Actual native X original proof required.');return Object.freeze(copy(value.proof));}
export function requireQaXQuiescenceProof(token,{reservation,stateHash}={}){const value=quiescence.get(token);assert(value&&value.reservation===reservation&&value.proof.snapshotHash===stateHash,'Actual bound X quiescence proof required.');value.validate();const now=value.now();assert(now>=value.proof.checkedAt&&now-value.proof.startedAt<30000,'X quiescence proof became stale/ahead.');return Object.freeze(copy(value.proof));}

const actorCore=()=>import('./devnet-qa-source-actor-state-v4.mjs');
const fileCore=()=>import('./devnet-qa-reward-file-quiescence.mjs');
const caseCore=()=>import('./devnet-qa-source-contract-v4.mjs');
function deployment(context,expected){assert(context?.cluster===expected?.cluster&&context.genesisHash===expected.genesisHash&&context.programId===expected.programId
  &&context.programDataSha256===expected.programDataSha256&&context.authority===expected.authority,'X original differs from reviewed native deployment.');}
function prefundSnapshot(state,context){
  const c=assertXPrefundingContext(context),i=c.intent,launch=state.launches?.[i.mint];
  assert(launch?.mint===i.mint&&launch.cluster==='devnet'&&launch.onchainVerified===true&&launch.pumpFeeRoute?.programId===c.programId
    &&launch.pumpFeeRoute.initialAuthority===c.authority&&/^[1-9][0-9]*$/.test(String(launch.xUserId)),'X launch source identity differs.');
  let envelope;
  const records=i.sources.map(member=>{
    const collection=state.collections?.[member.source],settled=state.v3Settlements?.[member.source],row=state.v3CreatorRewardFunding?.[member.source];
    assert(collection?.mint===i.mint&&collection.signature===member.source&&collection.cluster==='devnet'&&collection.onchainVerified===true
      &&settled?.mint===i.mint&&settled.status==='finalized'&&settled.settlementSignature===member.settlementSignature
      &&String(settled.allocationPlan?.creatorDirected?.xUserId)===String(launch.xUserId)
      &&String(settled.allocationPlan.creatorDirected.xLamports)===member.amount&&allocationAuditHash(settled.allocationPlan)===member.allocationHash,'X immutable collection/allocation differs.');
    assert(row?.mint===i.mint&&row.cluster==='devnet'&&row.programId===c.programId&&row.mode==='x-recipient-wallet-v1'&&row.category===0
      &&row.collectionSignature===member.source&&row.recipient===i.recipient&&row.amount===member.amount&&row.xWalletPreFunding,'Exact X pre-funding member is missing.');
    const saved=row.xWalletPreFunding;assertXPrefundingContext(saved.context);assert.deepEqual(saved.context,c,'Stored X original context differs.');
    if(envelope)assert.equal(allocationAuditHash(saved),allocationAuditHash(envelope),'Shared X originals differ between members.');else envelope=saved;
    assert(saved.attempts&&typeof saved.attempts==='object'&&!Array.isArray(saved.attempts),'Corrupt X attempt container.');
    return{source:member.source,collection,settled,row};
  });
  return{hash:allocationAuditHash({launch,records}),envelope};
}
const tuple=attempt=>({signature:attempt.signature,messageHash:attempt.messageHash,wireHash:digest(Buffer.from(attempt.transactionBase64,'base64'))});
export async function proveQaXOriginal({actor,context,phase,attempt:provided=null,connection,fileOriginalWitness=null,now=Date.now}){
  context=copy(context);provided=provided===null?null:copy(provided);
  const started=now(),core=await actorCore(),before=await core.readQaActorSnapshot(actor),descriptor=core.requireQaActorReservation(actor,{state:before});
  assert(descriptor.actor==='x-wallet');deployment(context,descriptor.deployment);
  assert.equal(await connection.getGenesisHash(),descriptor.deployment.genesisHash,'X original RPC genesis differs from reviewed deployment.');
  const prefund=context.schema==='x-unfunded-wallet-fee-context-v1';let plan,attempt,sourceHash,witness;
  if(prefund){const source=prefundSnapshot(before,context);sourceHash=source.hash;attempt=source.envelope.attempts[phase];}
  else{
    witness=(await fileCore()).requireQaRewardFileXOriginalWitness(fileOriginalWitness,{actor});
    assert(witness.contextHash===context.hash&&witness.phase===phase);plan=witness.plan;attempt=witness.attempt;
    assert.deepEqual(xWalletContext(plan,context),context);const sources=plan.batch?.sources?.map(s=>s.source)||[plan.sourceId];
    sourceHash=xClaimSourceHash(before,{mint:plan.mint,userId:plan.xClaim.userId,wallet:context.wallet,sources});assert.equal(sourceHash,plan.xClaim.sourceHash);
  }
  assert(attempt&&typeof attempt.signingToken==='string'&&attempt.signingToken.length&&typeof attempt.walletSignedTransaction==='string','Exact retained X signing CAS and wallet original required.');
  if(provided!==null)assert.equal(expiryObjectHash(provided),expiryObjectHash(attempt),'Caller original differs from actual repository.');
  const intent=requireQaXActorIntent(createQaXActorIntent({context,phase,plan,request:attempt.request,walletSignedTransaction:attempt.walletSignedTransaction,original:attempt}));
  assert(intent.mint===descriptor.mint&&intent.key===descriptor.key&&intent.intentHash===descriptor.intentHash,'Original belongs to another actor.');
  assert.deepEqual(descriptor.original,tuple(attempt),'Actual archive tuple differs.');
  const proof=prefund?await verifyXPrefundingReceipt({connection,context,attempt,loadFunding:loadFinalizedV3RewardFunding}):await verifyXWalletReceipt({connection,plan,context,attempt});
  assert(proof?.finalized===true&&proof.failed===false&&proof.balanceDeltaVerified===true&&proof.signature===attempt.signature,'X original requires exact successful finalized reconciliation.');
  const after=await core.readQaActorSnapshot(actor),current=core.requireQaActorReservation(actor,{state:after});assert.deepEqual(current.original,tuple(attempt));
  if(prefund)assert.equal(prefundSnapshot(after,context).hash,sourceHash,'X source changed during original proof.');
  else{const sources=plan.batch?.sources?.map(s=>s.source)||[plan.sourceId];assert.equal(xClaimSourceHash(after,{mint:plan.mint,userId:plan.xClaim.userId,wallet:context.wallet,sources}),sourceHash);(await fileCore()).requireQaRewardFileXOriginalWitness(fileOriginalWitness,{actor});}
  const checkedAt=now();assert(Number.isSafeInteger(started)&&Number.isSafeInteger(checkedAt)&&checkedAt>=started&&checkedAt-started<30000,'Native original proof became stale/ahead.');
  const value={version:4,actorId:descriptor.actorId,mint:descriptor.mint,contextHash:context.hash,phase,...tuple(attempt),finalized:true,failed:false,
    nativeProofHash:expiryObjectHash(proof),proofKind:'recipient-wallet-native-receipt'};
  const token=Object.freeze({});originals.set(token,{actor,proof:value,nativeProof:copy(proof),sourceHash,fileGenerationHash:witness?.generationHash||null});return token;
}
const record=v=>v&&typeof v==='object'&&!Array.isArray(v);
function xProjection(state,mint,plans){
  for(const name of['v3XClaims','v3CreatorRewardFunding'])assert(state[name]===undefined||record(state[name]),'Corrupt X financial bucket.');
  assert(Array.isArray(plans));
  const selected=plans.filter(plan=>{assert(record(plan),'Corrupt selected FILE plan.');assert(plan.kind==='x'||!/^((direct:)?x:)/.test(plan.id||''),'Unattributed selected X plan is unsupported.');return plan.kind==='x';});
  const sources=new Set(selected.flatMap(p=>p.batch?.sources?.map(s=>s.source)||[p.sourceId]));
  const claims=Object.fromEntries(Object.entries(state.v3XClaims||{}).filter(([key,row])=>row?.mint===mint||sources.has(key)));
  const fundings=Object.fromEntries(Object.entries(state.v3CreatorRewardFunding||{}).filter(([key,row])=>row?.mint===mint||row?.xWalletPreFunding?.context?.intent?.mint===mint||sources.has(key)));
  assert(Object.keys(claims).length<=128&&Object.keys(fundings).length<=128&&selected.length<=128,'Bounded X original audit exhausted.');
  return{claims,fundings,plans:selected};
}
// Capture every native source dependency actually consumed by the X validators,
// including linked rows whose fields are outside the narrower X status view.
function xSourceDependencies(state,mint,projection){
  const sources=new Set(),add=source=>{assert(typeof source==='string'&&source.length>0&&source.length<=256,'Bounded X source identity required.');sources.add(source);assert(sources.size<=128,'Bounded X source dependency audit exhausted.');};
  Object.keys(projection.claims).forEach(add);Object.keys(projection.fundings).forEach(add);
  const members=value=>{assert(Array.isArray(value)&&value.length>0&&value.length<=128,'Bounded X source membership required.');for(const member of value)add(member?.source);};
  for(const row of Object.values(projection.fundings))if(row?.xWalletPreFunding)members(row.xWalletPreFunding.context?.intent?.sources);
  for(const plan of projection.plans){if(plan.batch)members(plan.batch.sources);else add(plan.sourceId);}
  return{launch:state.launches?.[mint]??null,records:[...sources].sort().map(source=>({source,collection:state.collections?.[source]??null,
    settlement:state.v3Settlements?.[source]??null,funding:state.v3CreatorRewardFunding?.[source]??null,claim:state.v3XClaims?.[source]??null}))};
}
async function provePrefundGroups({state,projection,descriptor,connection}){
  const groups=new Set(),seen=new Map();
  for(const row of Object.values(projection.fundings)){
    assert(record(row)&&row.xWalletPreFunding,'Legacy X funding requires its explicit maintained native proof contract.');
    const context=assertXPrefundingContext(row.xWalletPreFunding.context);deployment(context,descriptor.deployment);
    const source=prefundSnapshot(state,context);if(groups.has(context.hash))continue;groups.add(context.hash);
    const envelope=source.envelope,attempts=envelope.attempts;
    assert(Object.keys(attempts).every(phase=>['automation','vault','funding'].includes(phase))&&attempts.funding?.transactionBase64,'Unknown or incomplete X pre-funding phases remain original-only.');
    const fees=[];
    for(const phase of['automation','vault','funding']){
      const attempt=attempts[phase];if(attempt===undefined)continue;
      assert(record(attempt)&&attempt.state==='verified'&&typeof attempt.signingToken==='string'&&attempt.signingToken.length&&attempt.proof
        &&attempt.proofHash===expiryObjectHash(attempt.proof),'Unverified X pre-funding original remains held.');
      const binding=requireQaXActorIntent(createQaXActorIntent({context,phase,request:attempt.request,walletSignedTransaction:attempt.walletSignedTransaction,original:attempt})).nativeBinding;
      const identity={contextHash:context.hash,phase,signature:binding.signature,messageHash:binding.messageHash,wireHash:binding.wireHash},prior=seen.get(binding.signature);
      if(prior)assert.deepEqual(prior,identity,'An X signature has conflicting source contexts.');else{assert(seen.size<128,'Bounded native X original audit exhausted.');seen.set(binding.signature,identity);}
      const proof=await verifyXPrefundingReceipt({connection,context,attempt,loadFunding:loadFinalizedV3RewardFunding}),stored=attempt.proof;
      assert(proof?.failed===false&&proof.finalized===true&&proof.balanceDeltaVerified===true&&stored.contextHash===context.hash&&stored.phase===phase
        &&stored.signature===proof.signature&&stored.finalized===true&&stored.failed===false&&stored.balanceDeltaVerified===true
        &&stored.feePayer===context.wallet&&String(stored.feeLamports)===String(proof.feeLamports),'X pre-funding native original proof is unavailable or differs.');
      fees.push({phase,signature:proof.signature,feePayer:proof.feePayer,feeLamports:String(proof.feeLamports),authorityAccountRentLamports:String(proof.authorityAccountRentLamports)});
    }
    for(const member of context.intent.sources){const saved=state.v3CreatorRewardFunding[member.source];
      assert(saved.status==='finalized'&&saved.balanceDeltaVerified===true&&saved.signature===attempts.funding.signature
        &&saved.signedTransaction===attempts.funding.transactionBase64&&Array.isArray(saved.xWalletFeeProofs)
        &&saved.xWalletFeeProofsHash===allocationAuditHash(saved.xWalletFeeProofs)&&saved.xWalletFeeProofsHash===allocationAuditHash(fees),'The complete native funding publication is unresolved.');
    }
  }
  return{fundingGroups:groups.size,originals:seen.size};
}
async function provePaidWalletPlans({state,projection,descriptor,connection}){
  const covered=new Set(),seen=new Map();let walletPaidPlans=0;
  for(const plan of projection.plans){
    assert(plan.feePayerMode==='recipient-wallet-v1','Legacy authority-paid X requires its complete retained maintained payout provenance; status is not proof.');
    assert(plan.status==='paid'&&plan.mint===descriptor.mint,'An unpaid or unknown X FILE original remains held.');
    const context=xWalletContext(plan,{programId:descriptor.deployment.programId,authority:descriptor.deployment.authority,programDataSha256:descriptor.deployment.programDataSha256});deployment(context,descriptor.deployment);
    const members=plan.batch?.sources||[{source:plan.sourceId,amount:plan.manifest.totalAmount,fundingSignature:plan.fundingSignature}],sources=members.map(m=>m.source),wallet=context.wallet;
    assert(members.length>0&&members.length<=128&&new Set(sources).size===sources.length&&members.reduce((n,m)=>n+BigInt(m.amount),0n)===BigInt(plan.manifest.totalAmount),'Exact X source membership differs.');
    assert.equal(xClaimSourceHash(state,{mint:plan.mint,userId:plan.xClaim.userId,wallet,sources}),plan.xClaim.sourceHash,'Paid X immutable source differs.');
    const payment=plan.payments?.[wallet],attempts=plan.xWalletAttempts;
    assert(record(attempts)&&Object.keys(attempts).every(p=>['vault','reserve','cycle','payout'].includes(p))&&attempts.cycle&&attempts.payout,'The complete X native phase originals are unavailable.');
    assert(payment?.status==='paid'&&payment.signature===attempts.payout.signature&&payment.amount===plan.manifest.totalAmount&&payment.amountReceived===plan.manifest.totalAmount,'Paid X payment publication differs.');
    for(const member of members){
      const row=projection.claims[member.source],funding=projection.fundings[member.source],allocation=state.v3Settlements?.[member.source]?.allocationPlan?.creatorDirected;
      assert(!covered.has(member.source)&&row?.cluster==='devnet'&&row.mint===plan.mint&&row.collectionSignature===member.source&&row.sourceCollectionSignature===member.source
        &&row.wallet===wallet&&row.xUserId===plan.xClaim.userId&&row.status==='paid'&&row.amountLamports===member.amount&&row.fundingSignature===member.fundingSignature
        &&String(allocation?.xUserId)===row.xUserId&&String(allocation.xLamports)===member.amount&&funding?.signature===member.fundingSignature
        &&(plan.batch?row.batchId===plan.sourceId:!row.batchId)&&row.payment?.signature===payment.signature,'The PG paid X member is missing or differs.');
      assert.equal(expiryObjectHash(row.payment),expiryObjectHash(payment),'PG and FILE X payment publications differ.');covered.add(member.source);
    }
    const verified=[];
    for(const phase of ['vault','reserve','cycle','payout']){
      const attempt=attempts[phase];if(attempt===undefined)continue;
      assert(record(attempt)&&attempt.state==='verified'&&typeof attempt.signingToken==='string'&&attempt.signingToken.length&&attempt.proofHash===expiryObjectHash(attempt.proof),'Unverified X native original remains held.');
      const binding=requireQaXActorIntent(createQaXActorIntent({context,phase,plan,request:attempt.request,walletSignedTransaction:attempt.walletSignedTransaction,original:attempt})).nativeBinding;
      const identity={contextHash:context.hash,phase,...tuple(attempt)},prior=seen.get(binding.signature);assert(!prior,'An X original is attributed to multiple FILE plans.');assert(seen.size<128,'Bounded X native audit exhausted.');seen.set(binding.signature,identity);
      const proof=await verifyXWalletReceipt({connection,plan,context,attempt}),stored=attempt.proof;
      assert(proof?.finalized===true&&proof.failed===false&&proof.balanceDeltaVerified===true&&stored?.finalized===true&&stored.failed===false&&stored.balanceDeltaVerified===true
        &&stored.contextHash===context.hash&&stored.phase===phase&&stored.signature===proof.signature&&stored.messageHash===proof.messageHash
        &&stored.feePayer===wallet&&String(stored.feeLamports)===String(proof.feeLamports),'Paid X native receipt is unavailable or differs.');
      if(phase==='payout')assert(payment.finalized===true&&payment.failed===false&&payment.balanceDeltaVerified===true&&payment.xWalletTransactionVerified===true
        &&payment.contextHash===context.hash&&payment.messageHash===proof.messageHash&&payment.payment===proof.payment&&payment.grossRewardLamports===plan.manifest.totalAmount,'X payout native publication differs.');
      verified.push(proof);
    }
    const funding=xClaimFundingFees(state,{sources,wallet});assert(funding.fundingFeeCoverage==='complete-retained-originals'&&Array.isArray(plan.xClaim.fundingFeeProofs),'X whole-journey fee provenance is unavailable.');
    const normalize=ps=>ps.map(p=>({phase:p.phase,signature:p.signature,feePayer:p.feePayer,feeLamports:String(p.feeLamports),authorityAccountRentLamports:String(p.authorityAccountRentLamports)})).sort((a,b)=>a.signature.localeCompare(b.signature));
    assert.deepEqual(normalize(plan.xClaim.fundingFeeProofs),normalize(funding.fundingFeeProofs),'X funding fee source differs.');
    const fees=new Map([...funding.fundingFeeProofs,...verified].map(p=>[p.signature,BigInt(p.feeLamports)])),total=[...fees.values()].reduce((n,v)=>n+v,0n),post=verified.reduce((n,p)=>n+BigInt(p.feeLamports),0n);
    assert(payment.walletNetworkFeesLamports===String(total)&&payment.postFundingWalletNetworkFeesLamports===String(post)&&payment.feeCoverage==='complete-retained-originals'
      &&payment.netClaimLamports===String(BigInt(plan.manifest.totalAmount)-total),'X gross/net fee publication differs.');walletPaidPlans++;
  }
  assert(Object.keys(projection.claims).every(source=>covered.has(source)),'A PG X claim lacks its exact paid FILE native original.');
  return{claims:covered.size,walletPaidPlans,originals:seen.size};
}
export async function proveQaXQuiescence({reservation,state,connection,fileObservation,now=Date.now}){
  // Detach JSON inputs before clock/module/store/RPC callbacks can run. Opaque
  // reservation and FILE brands retain their identity and fixed validators.
  state=copy(state);
  const startedAt=now(),core=await caseCore(),descriptor=core.requireQaCaseReservation(reservation,{state}),files=await fileCore(),observation=copy(files.requireQaRewardFileXObservation(fileObservation,{reservation})),projection=xProjection(state,descriptor.mint,observation.plans);
  const sourceHash=allocationAuditHash(xSourceDependencies(state,descriptor.mint,projection)),owned=await core.readQaCaseSnapshot(reservation);
  assert.equal(allocationAuditHash(xProjection(owned,descriptor.mint,observation.plans)),allocationAuditHash(projection),'X snapshot differs from actual owned PG.');
  assert.equal(allocationAuditHash(xSourceDependencies(owned,descriptor.mint,projection)),sourceHash,'X native source dependencies differ from actual owned PG.');
  assert.equal(await connection.getGenesisHash(),descriptor.deployment.genesisHash,'X quiescence RPC genesis differs.');
  const funded=await provePrefundGroups({state,projection,descriptor,connection});
  const paid=await provePaidWalletPlans({state,projection,descriptor,connection});
  const finalState=await core.readQaCaseSnapshot(reservation),again=files.requireQaRewardFileXObservation(fileObservation,{reservation});
  assert.equal(allocationAuditHash(xProjection(finalState,descriptor.mint,again.plans)),allocationAuditHash(projection),'X state changed during quiescence proof.');
  assert.equal(allocationAuditHash(xSourceDependencies(finalState,descriptor.mint,projection)),sourceHash,'X native source dependencies changed during proof.');
  assert.equal(again.generationHash,observation.generationHash);const checkedAt=now();assert(Number.isSafeInteger(startedAt)&&Number.isSafeInteger(checkedAt)&&checkedAt>=startedAt&&checkedAt-startedAt<30000,'X quiescence proof became stale/ahead.');
  const proof={version:4,reservationId:descriptor.reservationId,mint:descriptor.mint,snapshotHash:descriptor.financialStateHash,fileGenerationHash:observation.generationHash,...funded,...paid,originals:funded.originals+paid.originals,startedAt,checkedAt};
  const token=Object.freeze({});quiescence.set(token,{reservation,proof,now,validate:()=>{core.requireQaCaseReservation(reservation);files.requireQaRewardFileXObservation(fileObservation,{reservation});}});return token;
}
