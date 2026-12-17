import assert from 'node:assert/strict';
import {createHash,randomUUID} from 'node:crypto';
import {isDeepStrictEqual} from 'node:util';
import {PublicKey,Transaction,VersionedTransaction} from '@solana/web3.js';
import bs58 from 'bs58';
import {verifyWalletPaidClaim,prepareWalletPaidClaim} from './wallet-paid-claim.mjs';
import {signTransaction} from './transaction-signing.mjs';
import {createGenerationRewardBoundary,requireGenerationRewardOriginal,capturedGenerationRewardStore,generationScopedRewardStore} from './devnet-generation-reward-boundary.mjs';
import {expiryObjectHash} from './reward-expiry-attempt.mjs';
import {xWalletContext,inspectXWalletStage,requireXWalletOriginal,verifyXWalletReceipt,X_WALLET_MAX_PRIORITY} from './x-wallet-reward-proof.mjs';
import {SOLANA_GENESIS} from '../solana-network.js';
import {getQaSourceActorFacade,requireQaSourceActorFacade} from './devnet-qa-source-actors-v4.mjs';
import {requireQaActorReservation,readQaActorSnapshot} from './devnet-qa-source-actor-state-v4.mjs';
import {QA_SOURCE_MINT} from './devnet-qa-source-fence.mjs';
import {commitQaRewardFileActorMutation,commitQaRewardFileArchive,captureQaRewardFileXOriginal} from './devnet-qa-reward-file-guard-v4.mjs';
import {abandonUnsignedQaRewardFileArchive,markQaRewardFileArchiveSigning} from './devnet-qa-reward-file-guard-v4.mjs';
import {createQaXActorIntent,proveQaXOriginal} from './devnet-qa-x-quiescence.mjs';
import {allocationAuditHash} from './allocation-audit-hash.mjs';
import {awaitXOriginalLanding,rebroadcastXOriginal} from './x-wallet-rebroadcast.mjs';
import {presignXWalletDraft,completePresignedXWallet,withoutAppSignature,presignedDraftUsable,presignedOriginalExpired,earlyApproval} from './x-wallet-presign.mjs';

const digest=b=>createHash('sha256').update(b).digest('hex');
const pending=(attempt,message='The existing X original needs finalized reconciliation; no replacement is authorized.')=>Object.assign(Error(message),{
 code:'X_WALLET_ORIGINAL_PENDING',data:{status:'verification-pending',code:'X_WALLET_ORIGINAL_PENDING',signature:attempt?.signature||null,
  walletSignatureRetained:Boolean(attempt?.walletSignedTransaction),authoritySigningStarted:Boolean(attempt?.signingToken),retryable:true,originalOnly:true}});
const approval=data=>Object.assign(Error('Approve this exact X claim phase in your receiving wallet.'),{code:'X_WALLET_APPROVAL_REQUIRED',data});
const safe=n=>Number.isSafeInteger(n)&&n>=0;
const requestFor=row=>({...structuredClone(row.request),status:'awaiting-wallet-signature'});

// This transport is constructed by the X route/chain only. It never creates a
// recipient signature, replaces an original, or changes a shared payout schema.
export function createXWalletPhaseTransport({connection,storage,policy,context,authority,assertCurrent,requestApproval,now=Date.now,qaFacade,qaSourcePlan=null,qaSourceFileStore=null,generation,applicationStore,generationRewardStore,generationPermit,generationOriginal}){
 const generationBoundary=createGenerationRewardBoundary({generation,applicationStore,rewardStore:generationRewardStore||qaSourceFileStore});
 const generationSubject=context.schema==='x-unfunded-wallet-fee-context-v1'?{...context.intent,mint:context.intent.mint}:qaSourcePlan;
 const generationOperation=context.schema==='x-unfunded-wallet-fee-context-v1'?'fund':'payout';
 const admitGeneration=()=>generationBoundary.acquire(generationSubject,generationOperation,{generationPermit,intentId:context.hash,intentHash:context.hash});
 assert(context.cluster==='devnet'&&context.genesisHash===SOLANA_GENESIS.devnet&&/^[a-f0-9]{64}$/.test(context.hash)&&String(authority?.publicKey)===context.authority);
 assert(new Set([context.wallet,context.authority,context.programId]).size===3&&[context.wallet,context.authority].every(k=>PublicKey.isOnCurve(new PublicKey(k).toBytes())));
 assert(typeof assertCurrent==='function'&&typeof requestApproval==='function'&&['readStage','changeStage','assertContext'].every(k=>typeof storage?.[k]==='function'));
 assert(['validateContext','inspectStage','requireOriginal','verifyReceipt'].every(k=>typeof policy?.[k]==='function')&&Array.isArray(policy.phases)&&policy.phases.length<=4&&policy.phases.length>0
  &&new Set(policy.phases).size===policy.phases.length&&policy.phases.every(p=>['vault','reserve','cycle','payout','automation','funding'].includes(p)));
 policy.validateContext();
 const mint=context.schema==='x-unfunded-wallet-fee-context-v1'?context.intent.mint:qaSourcePlan?.mint;
 if((qaFacade||process.env.FUNDED_DEVNET_QA_SOURCE_FENCE_ENABLED==='true')&&context.schema!=='x-unfunded-wallet-fee-context-v1')assert(qaSourcePlan,'Actual funded-X native plan required.');
 const candidate=mint===QA_SOURCE_MINT?(qaFacade||getQaSourceActorFacade({mode:'retention'})):null,qa=candidate?requireQaSourceActorFacade(candidate):null;
 if(qa)assert.equal(qa.mint,mint);
 const requireFreshPreparation=()=>{if(qa)qa.requireFreshPreparation();};
 const actors=new Map(),completions=new Map();
 const nativeIntent=(phase,extra={})=>createQaXActorIntent({context,phase,plan:qaSourcePlan,...extra});
 const actorState=async actor=>requireQaActorReservation(actor,{state:await readQaActorSnapshot(actor)});
 async function actorFor(phase,{create=false,saved=null}={}){
  if(!qa)return null;
  if(!actors.has(phase))actors.set(phase,await qa.lookupActor({nativeIntent:nativeIntent(phase)}));
  let actor=actors.get(phase);
  if(create&&!actor){if(saved?.walletSignedTransaction||saved?.signingToken||saved?.transactionBase64)throw pending(saved,'This retained original is proof-only; no replacement admission.');actor=await qa.reserveActor({nativeIntent:nativeIntent(phase)});actors.set(phase,actor);}
  if(create){const row=await actorState(actor);if(row.status!=='reserved'||row.original)throw pending(saved,'The existing native actor is original reconciliation only.');}
  return actor;
 }
 let running=false;
 const freshTransport=async()=>{await current();await policy.assertFreshAuthorization?.();};
 // QA fence actors and generation reward originals keep the sign-after-approval order.
 const presignAllowed=()=>policy.presign===true&&!qa&&!generationBoundary.selected();
 async function discardPresignedDraft(phase,saved){
  await change(phase,(all,active)=>{assert(isDeepStrictEqual(active,saved)&&active.state==='awaiting-wallet'&&!active.walletSignedTransaction&&!active.transactionBase64,
   'The co-signed X approval changed before it could be renewed.');delete all[phase];return null;});
  console.log(JSON.stringify({event:'x_wallet_presigned_draft_renewed',phase,walletApprovalId:saved.walletApprovalId,blockhash:saved.blockhash,contextHash:saved.contextHash}));
 }
 // The wallet signed the exact co-signed message: archive the full original first, then send.
 async function sendPresigned(stage,saved,signed,done){
  const phase=stage.phase,valid=await connection.isBlockhashValid(saved.blockhash,{commitment:'confirmed'});
  if(valid?.value!==true&&await presignedOriginalExpired(connection,{signature:done.signature,blockhash:saved.blockhash})){
   // Never sent and can no longer land: ask the wallet for a new approval at once.
   await discardPresignedDraft(phase,saved);throw approval(await approvalRequest(await createDraft(stage)));
  }
  const attempt={...saved,state:'signed',walletSignedTransaction:signed,transactionBase64:done.bytes.toString('base64'),signature:done.signature,messageHash:done.messageHash,
   feeLamports:Number(saved.request.quotedNetworkFeeLamports),signingToken:randomUUID(),transportIntent:true};
  policy.requireOriginal(attempt);
  await change(phase,(all,active)=>{assert(isDeepStrictEqual(active,saved),'The co-signed X approval changed before it was archived.');all[phase]=attempt;},{archive:true,presigned:true});
  try{await connection.sendRawTransaction(done.bytes,{skipPreflight:true,preflightCommitment:'confirmed',maxRetries:5});}catch{/* Unknown outcome: re-sent below and on later checks. */}
  await awaitXOriginalLanding({connection,attempt,guard:()=>storage.assertContext()});
  const proof=await reconcile(phase);return proof.signature;
 }
 const read=async phase=>structuredClone(await storage.readStage(phase));
 const change=async(phase,mutate,options)=>{
  const boundOptions=qa&&qaSourceFileStore&&!options?.fileMutationPermit?{...options,qaActor:actors.get(phase)||null}:options;
  if(!generationBoundary.selected())return storage.changeStage(phase,mutate,boundOptions);
  // A late full original must be captured even after current admission expires.
  if(!options?.archive)await admitGeneration();
  return storage.changeStage(phase,async(...args)=>{
   if(!options?.archive)await admitGeneration();const result=await mutate(...args);
   if(!options?.archive)await admitGeneration();return result;
  },boundOptions);
 };
 async function feeSummary(){
  const fees=new Map();let unresolved=false;
  const add=p=>{assert(typeof p?.signature==='string'&&p.signature&&p.feePayer===context.wallet&&/^(0|[1-9]\d*)$/.test(String(p.feeLamports)));const old=fees.get(p.signature);assert(!old||old===String(p.feeLamports),'Conflicting X original fee.');fees.set(p.signature,String(p.feeLamports));};
  const outer=policy.readOuterUserFees?await policy.readOuterUserFees():null;
  if(!outer)for(const p of policy.priorWalletFeeProofs||[])add(p);
  if(outer){assert(Array.isArray(outer.proofs)&&typeof outer.complete==='boolean');for(const p of outer.proofs)add(p);unresolved=outer.unresolvedOriginal;}
  for(const phase of policy.phases){const a=await read(phase);if(!a)continue;
   if(a.proof&&['verified','finalized-failed'].includes(a.state)){
    const original=policy.requireOriginal(a),p=a.proof;assert(a.proofHash===expiryObjectHash(p)&&p.contextHash===context.hash&&p.phase===phase&&p.signature===original.signature&&p.finalized&&p.balanceDeltaVerified&&p.feePayer===context.wallet);add(p);
   }else if(a.signingToken||a.transactionBase64)unresolved=true;
  }
  const complete=outer?outer.complete&&policy.priorWalletFeeCoverage!=='incomplete':policy.priorWalletFeeCoverage==='complete';
  return{knownUserNetworkFeesLamports:String([...fees.values()].reduce((n,v)=>n+BigInt(v),0n)),userFeeCoverage:complete?'complete-retained-originals':'partial-lower-bound',feeSummaryScope:outer?'captured-outer-claim':'current-phase-context',outerClaimFeeScopeHash:outer?.scopeHash||null,outerClaimGrossRewardLamports:outer?.grossRewardLamports||null,unresolvedOriginal:unresolved,blockingOriginalStatus:outer?.blockingOriginals?.some(p=>p.status==='finalized-failed')?'finalized-failed':null};
 }
 async function approvalRequest(saved){
  const request=requestFor(saved),summary=await feeSummary();requireFreshPreparation();const gross=summary.outerClaimGrossRewardLamports??policy.approvalDetails?.grossRewardLamports??policy.approvalDetails?.plannedRewardLamports;
  assert(/^(0|[1-9]\d*)$/.test(String(gross)));const known=BigInt(summary.knownUserNetworkFeesLamports),quote=BigInt(request.quotedNetworkFeeLamports),maximum=BigInt(request.maximumNetworkFeeLamports),complete=summary.userFeeCoverage==='complete-retained-originals';
  return{...request,...summary,wholeClaimNetLamports:null,remainingPhaseFeeCoverage:'unmeasured-until-required-phases-finish',estimatedNetAfterQuotedPhaseLamports:complete?String(BigInt(gross)-known-quote):null,
   netAfterMaximumPhaseFeeLamports:complete?String(BigInt(gross)-known-maximum):null,quotedCostMeetsOrExceedsGross:known+quote>=BigInt(gross),maximumCostMeetsOrExceedsGross:known+maximum>=BigInt(gross)};
 }
 async function retainFeeSummary(error){
  const diagnostic=error.data?.blockingOriginalStatus==='wallet-approval-unusable'?{blockingOriginalStatus:'wallet-approval-unusable',retryable:false,walletSignatureRetained:true,authoritySigningStarted:false}:{};
  try{error.data={...(error.data||{}),...await feeSummary(),...diagnostic};}catch{error.data={...(error.data||{}),feeSummaryUnavailable:true,...diagnostic};}return error;
 }
 const fresh=started=>assert(now()-started>=0&&now()-started<=30000,'X claim public facts expired before signing or transport.');
 async function quoteRent(stage){
  const sizes=stage.rentSizes||[stage.rentSize];assert(Array.isArray(sizes)&&sizes.length>0&&sizes.length<=16&&sizes.every(n=>Number.isSafeInteger(n)&&n>0&&n<=10000));
  const items=await Promise.all(sizes.map(async size=>({size,lamports:await connection.getMinimumBalanceForRentExemption(size,'confirmed')})));
  assert(items.every(i=>safe(i.lamports)&&i.lamports>0));const total=items.reduce((n,i)=>n+i.lamports,0);assert(safe(total)&&total>0);return{total,items};
 }
 async function current(){await admitGeneration();policy.validateContext();await assertCurrent();await storage.assertContext();if(policy.readOuterUserFees){const outer=await policy.readOuterUserFees();const foreign=outer.blockingOriginals?.find(p=>p.contextHash!==context.hash);if(foreign)throw pending({signature:foreign.signature},foreign.status==='finalized-failed'?'A finalized-failed original in this outer X claim remains original-only; no fresh signature is authorized.':'An original in this outer X claim is unresolved; no fresh signature is authorized.');}}
 async function inspectRetainedWalletApproval(phase,saved){
  // Status evidence only: this path cannot renew, sign, simulate or send. Its one
  // write discards a provably expired, never-signed approval (see below). It runs
  // before expensive current-readiness checks so an unusable retained partial
  // cannot be mistaken for an approval that is still being requested.
  if(context.cluster!=='devnet'||saved.state!=='wallet-approved'||!saved.walletSignedTransaction)return;
  let unusable=false;
  try{
   policy.validateContext();await storage.assertContext();
   assert(saved.version===1&&saved.schema==='x-recipient-wallet-original-v1'&&saved.contextHash===context.hash&&saved.phase===phase
    &&!saved.signingToken&&!saved.transactionBase64&&!saved.signature&&/^[a-f0-9]{64}$/.test(saved.walletApprovalId)
    &&saved.request?.walletApprovalId===saved.walletApprovalId&&saved.request.phase===phase);
   const signed=saved.walletSignedTransaction;assert(typeof signed==='string'&&signed.length<=2400);
   const bytes=Buffer.from(signed,'base64');assert(bytes.length<=1232&&bytes.toString('base64')===signed);
   const stage=policy.inspectStage(Transaction.from(bytes));assert(stage.phase===phase);
   const walletTx=verifyWalletPaidClaim({signedTransaction:signed,instructions:stage.expected.instructions,wallet:context.wallet,authority:context.authority});
   assert(walletTx.signatures.length===2&&String(walletTx.signatures[0].publicKey)===context.wallet
    &&String(walletTx.signatures[1].publicKey)===context.authority&&walletTx.signatures[1].signature===null);
   const started=now();assert(await connection.getGenesisHash()===context.genesisHash);
   const slot=await connection.getSlot('finalized');assert(Number.isSafeInteger(slot)&&slot>0);
   const valid=await connection.isBlockhashValid(walletTx.recentBlockhash,{commitment:'finalized',minContextSlot:slot});
   assert(typeof valid?.value==='boolean'&&Number.isSafeInteger(valid.context?.slot)&&valid.context.slot>=slot);fresh(started);
   // A newer wallet hash can be missing from an older finalized bank. Refuse
   // the diagnostic if the current confirmed view still recognizes it.
   const confirmed=valid.value===false?await connection.isBlockhashValid(walletTx.recentBlockhash,{commitment:'confirmed',minContextSlot:valid.context.slot}):null;
   if(confirmed)assert(typeof confirmed.value==='boolean'&&Number.isSafeInteger(confirmed.context?.slot)&&confirmed.context.slot>=valid.context.slot);
   else assert(valid.value===true);
   await storage.assertContext();assert(isDeepStrictEqual(await read(phase),saved),'The retained wallet approval changed during status verification.');fresh(started);
   unusable=valid.value===false&&confirmed.value===false;
  }catch{throw pending(saved);}
  // Expired on both finalized and confirmed views, never authority-signed or sent:
  // it can never land, so discarding it cannot pay twice. The next attempt asks the
  // wallet for a fresh approval. QA fence actors keep their stricter proof-only rule.
  if(unusable&&!qa){await discardExpiredWalletApproval(phase,saved);return;}
  if(unusable){const error=pending(saved,'The saved wallet approval is not currently valid for submission. It remains retained for review; no replacement is authorized.');
   Object.assign(error.data,{blockingOriginalStatus:'wallet-approval-unusable',retryable:false,walletSignatureRetained:true,authoritySigningStarted:false});throw error;}
 }
 async function discardExpiredWalletApproval(phase,saved){
  await change(phase,(all,active)=>{
   assert(isDeepStrictEqual(active,saved)&&active.state==='wallet-approved'&&!active.signingToken&&!active.transactionBase64&&!active.signature&&!active.transportIntent,
    'The retained wallet approval changed before it could be discarded.');
   delete all[phase];return null;
  });
  console.log(JSON.stringify({event:'x_wallet_expired_approval_discarded',phase,walletApprovalId:saved.walletApprovalId,
   blockhash:saved.blockhash||null,contextHash:saved.contextHash}));
 }
 async function reconcile(phase){
  await admitGeneration();
  const saved=await read(phase);if(!saved)return null;
  if(!saved.transactionBase64){if(saved.state==='signing'||saved.signingToken)throw pending(saved);await inspectRetainedWalletApproval(phase,saved);return null;}
  const original=policy.requireOriginal(saved);assert(original.transaction.verifySignatures()&&original.transaction.signatures.length===2
   &&String(original.transaction.signatures[0].publicKey)===context.wallet&&String(original.transaction.signatures[1].publicKey)===context.authority);
  const actor=await actorFor(phase);let actorRow=actor?await actorState(actor):null;
  if(actor&&!actorRow.original){nativeIntent(phase,{request:saved.request,walletSignedTransaction:saved.walletSignedTransaction,original:saved});await qa.bindArchived(actor,{signature:original.signature,messageHash:digest(original.message),wireHash:digest(Buffer.from(saved.transactionBase64,'base64'))});actorRow=await actorState(actor);}
  const proof=await policy.verifyReceipt(saved);
  if(!proof){if(!qa&&!generationBoundary.selected())await rebroadcastXOriginal({connection,attempt:saved,guard:freshTransport}).catch(()=>{});throw pending(saved);}
  assert(proof.contextHash===context.hash&&proof.phase===phase&&proof.signature===original.signature&&proof.finalized===true&&proof.balanceDeltaVerified===true
   &&proof.feePayer===context.wallet&&String(proof.feeLamports)===String(saved.feeLamports)&&typeof proof.failed==='boolean');
  const retained=qa&&saved.state==='verified'&&saved.proofHash===expiryObjectHash(saved.proof)&&saved.proof?.signature===proof.signature&&saved.proof.contextHash===context.hash
   &&saved.proof.phase===phase&&saved.proof.failed===false&&saved.proof.finalized===true&&saved.proof.balanceDeltaVerified===true&&saved.proof.feePayer===proof.feePayer&&String(saved.proof.feeLamports)===String(proof.feeLamports);
  if(qa&&!actor&&!retained)throw pending(saved,'The old original has no mutable native admission; retain its exact receipt for reconciliation.');
  if(actorRow?.status==='finalized'&&!retained)throw pending(saved,'A completed actor cannot publish a changed original proof.');
  if(!retained)await change(phase,(_all,active)=>{assert(active?.transactionBase64===saved.transactionBase64&&active.contextHash===context.hash);active.state=proof.failed?'finalized-failed':'verified';active.proof=structuredClone(proof);active.proofHash=expiryObjectHash(proof);});
  if(proof.failed)throw pending({...saved,signature:proof.signature},'This exact X original finalized with an on-chain failure. Its receipt and fee are retained; no replacement is authorized.');
  if(actor&&actorRow.status!=='finalized'){
   const fileOriginalWitness=qaSourceFileStore?await captureQaRewardFileXOriginal({actor,rewardStore:qaSourceFileStore,contextHash:context.hash,phase}):null;
   const token=await proveQaXOriginal({actor,context,phase,attempt:await read(phase),connection,fileOriginalWitness,now});
   if(qaSourceFileStore&&['cycle','payout'].includes(phase))completions.set(phase,{actor,proof:token});else await qa.completeOriginal(actor,token);
  }
  return retained?structuredClone(saved.proof):proof;
 }
 async function reconcileAll(){await admitGeneration();try{const proofs=[];for(const phase of policy.phases){const proof=await reconcile(phase);if(proof)proofs.push(proof);}return proofs;}catch(error){throw await retainFeeSummary(error);}}
 async function createDraft(stage){
  requireFreshPreparation();
  const started=now();await current();assert(await connection.getGenesisHash()===context.genesisHash);
  const [latest,slot,rents]=await Promise.all([connection.getLatestBlockhash('confirmed'),connection.getSlot('confirmed'),quoteRent(stage)]),rent=rents.total;
  assert(Number.isSafeInteger(slot)&&slot>0&&safe(rent)&&rent>0&&Number.isSafeInteger(latest?.lastValidBlockHeight)&&latest.lastValidBlockHeight>0);
  const transaction=prepareWalletPaidClaim({instructions:stage.expected.instructions,wallet:context.wallet,blockhash:latest.blockhash}),tx=Transaction.from(Buffer.from(transaction,'base64'));
  const [fee,balance,minimum,operator]=await Promise.all([connection.getFeeForMessage(tx.compileMessage(),'confirmed'),connection.getBalance(new PublicKey(context.wallet),{commitment:'confirmed',minContextSlot:slot}),connection.getMinimumBalanceForRentExemption(0,'confirmed'),connection.getBalance(authority.publicKey,{commitment:'confirmed',minContextSlot:slot})]);
  assert(safe(fee?.value)&&fee.value===10000&&fee.context?.slot>=slot&&safe(balance)&&safe(minimum)&&safe(operator)&&BigInt(balance)>=BigInt(fee.value)+BigInt(minimum)
   &&BigInt(operator)>=3000000000n+BigInt(rent),'Current X network fee, wallet funds or protected authority rent reserve is unavailable.');fresh(started);
  const walletApprovalId=expiryObjectHash({contextHash:context.hash,phase:stage.phase,transaction,feeLamports:fee.value,rentLamports:rent});
  const details=structuredClone(policy.approvalDetails||{});
  const request={...details,mode:'x-recipient-wallet-v1',walletApprovalId,phase:stage.phase,recipient:context.wallet,wallet:context.wallet,feePayer:context.wallet,
   transaction,...(presignAllowed()?{authorityPresigned:true}:{}),
   quotedNetworkFeeLamports:String(fee.value),maximumNetworkFeeLamports:String(10000+X_WALLET_MAX_PRIORITY),maximumPriorityFeeLamports:String(X_WALLET_MAX_PRIORITY),
   maximumWalletDebitLamports:String(10000+X_WALLET_MAX_PRIORITY),authorityAccountRentLamports:String(rent),authorityAccountRentItems:rents.items,principalPayer:details.principalPayer||'reward-vault',accountRentPayer:context.authority,
   message:`Your receiving wallet pays this ${stage.phase} transaction's network fee. Account rent is paid by the app authority; the gross reward is unchanged.`};
  const draft={version:1,schema:'x-recipient-wallet-original-v1',phase:stage.phase,contextHash:context.hash,state:'awaiting-wallet',request,
   walletApprovalId,blockhash:latest.blockhash,lastValidBlockHeight:latest.lastValidBlockHeight,rentLamports:rent,createdAt:new Date(now()).toISOString()};
  await policy.assertFreshAuthorization?.();requireFreshPreparation();
  // App signs first, inside the same fresh window as the checks above; the wallet signs last.
  if(request.authorityPresigned){const signedDraft=await presignXWalletDraft({connection,authority,transactionBase64:transaction,slot});fresh(started);
   request.transaction=signedDraft.transaction;draft.presign=signedDraft.presign;}
  return change(stage.phase,(all,existing)=>{if(existing){assert(existing.contextHash===context.hash);return structuredClone(existing);}all[stage.phase]=draft;return structuredClone(draft);},{freshEligibility:true});
 }
 // The wallet approved an exact co-signed approval: complete and send it first, before any
 // rebuild or chain re-read. A Devnet blockhash lives about 35 s, and those reads can outlast
 // it, which made every approval arrive expired and ask the wallet again. An approval
 // already broadcast on arrival (x-wallet-early-send.mjs) is archived here too.
 let approvedInput=null;
 async function sendApprovedPresigned(walletApprovalId){
  if(!presignAllowed())return null;
  const given=/^[a-f0-9]{64}$/.test(String(walletApprovalId||''))?walletApprovalId:null;
  for(const phase of policy.phases){
   const saved=await read(phase);
   if(!saved?.presign||saved.state!=='awaiting-wallet'||saved.walletSignedTransaction||saved.transactionBase64)continue;
   const own=saved.walletApprovalId===given,remembered=earlyApproval(saved.walletApprovalId);
   if(!own&&!remembered)continue;
   await admitGeneration();
   if(running)throw pending(null,'Another X original is already being processed.');running=true;
   try{
    const stage=policy.inspectStage(Transaction.from(Buffer.from(withoutAppSignature(saved.request.transaction,context.authority),'base64')));
    assert(stage.phase===phase,'The co-signed X approval belongs to another phase.');
    const input=(own?await requestApproval(requestFor(saved)):null)||(remembered?{walletApprovalId:saved.walletApprovalId,walletSignedTransaction:remembered}:null);if(!input)return null;
    assert(input.walletApprovalId===saved.walletApprovalId,'The wallet approval belongs to another X phase.');
    const done=completePresignedXWallet({signed:input.walletSignedTransaction,saved,instructions:stage.expected.instructions,context});
    if(!done){approvedInput=input;return null;} // The wallet changed the message: the regular path handles it.
    return await sendPresigned(stage,saved,input.walletSignedTransaction,done);
   }finally{running=false;}
  }
  return null;
 }
 async function send(transaction){
  const generationScope=await admitGeneration();
  if(running)throw pending(null,'Another X original is already being processed.');running=true;
  try{
   const stage=policy.inspectStage(transaction);assert(policy.phases.includes(stage.phase));await reconcileAll();
   let saved=await read(stage.phase);
   if(saved?.transactionBase64){const proof=await reconcile(stage.phase);return proof.signature;}
   if(saved?.state==='signing')throw pending(saved);
   if(generationBoundary.selected())requireGenerationRewardOriginal(generationOriginal);
   requireFreshPreparation();
   await actorFor(stage.phase,{create:true,saved});
   saved||=await createDraft(stage);
   // A co-signed approval near expiry is renewed before it is shown again. Ask once: some callers consume the input.
   let input=approvedInput?.walletApprovalId===saved.walletApprovalId?approvedInput:saved.presign&&saved.state==='awaiting-wallet'?await requestApproval(requestFor(saved)):undefined;approvedInput=null;
   if(saved.presign&&saved.state==='awaiting-wallet'&&!input&&!await presignedDraftUsable(connection,saved)){await discardPresignedDraft(stage.phase,saved);saved=await createDraft(stage);}
   let signed;
   if(saved.walletSignedTransaction)signed=saved.walletSignedTransaction;
   else{
    const request=await approvalRequest(saved);requireFreshPreparation();input||=await requestApproval(request);
    if(!input){await policy.assertFreshAuthorization?.();requireFreshPreparation();throw approval(request);}
    assert(input.walletApprovalId===saved.walletApprovalId,'The wallet approval belongs to another X phase.');
    signed=input.walletSignedTransaction;
    if(saved.presign){
     const done=completePresignedXWallet({signed,saved,instructions:stage.expected.instructions,context});
     if(done)return await sendPresigned(stage,saved,signed,done);
     signed=withoutAppSignature(signed,context.authority);// The wallet changed the message: old path.
    }
   }
   const walletTx=verifyWalletPaidClaim({signedTransaction:signed,instructions:stage.expected.instructions,wallet:context.wallet,authority:context.authority});
   assert(walletTx.signatures.length===2&&String(walletTx.signatures[0].publicKey)===context.wallet&&String(walletTx.signatures[1].publicKey)===context.authority);
   await change(stage.phase,(_all,active)=>{assert(active?.walletApprovalId===saved.walletApprovalId&&!active.signingToken&&!active.transactionBase64);
    if(active.walletSignedTransaction)assert(active.walletSignedTransaction===signed,'An X wallet-signed original cannot be replaced.');active.walletSignedTransaction=signed;active.state='wallet-approved';});
   const started=now();await current();assert(await connection.getGenesisHash()===context.genesisHash);const slot=await connection.getSlot('confirmed');assert(Number.isSafeInteger(slot)&&slot>0);
   const [valid,height,fee,walletBalance,minimum,operatorBalance,rent]=await Promise.all([
    connection.isBlockhashValid(walletTx.recentBlockhash,{commitment:'confirmed',minContextSlot:slot}),connection.getBlockHeight('confirmed'),
    connection.getFeeForMessage(walletTx.compileMessage(),'confirmed'),connection.getBalance(new PublicKey(context.wallet),{commitment:'confirmed',minContextSlot:slot}),
    connection.getMinimumBalanceForRentExemption(0,'confirmed'),connection.getBalance(authority.publicKey,{commitment:'confirmed',minContextSlot:slot}),quoteRent(stage)]);
   const rentLamports=rent.total;
   assert(valid?.value===true&&valid.context?.slot>=slot&&safe(height)&&safe(fee?.value)&&fee.value>=10000&&fee.value<=Number(saved.request.maximumNetworkFeeLamports)
    &&fee.context?.slot>=slot&&safe(walletBalance)&&safe(minimum)&&BigInt(walletBalance)>=BigInt(fee.value)+BigInt(minimum)
    &&safe(operatorBalance)&&rentLamports<=saved.rentLamports&&BigInt(operatorBalance)>=3000000000n+BigInt(rentLamports),'The exact wallet-approved X fee, lifetime, funds or authority rent reserve is unavailable.');
   const lastValidBlockHeight=walletTx.recentBlockhash===saved.blockhash?saved.lastValidBlockHeight:height+151;
   assert(lastValidBlockHeight>height,'The original X wallet blockhash expired.');
   const versioned=VersionedTransaction.deserialize(walletTx.serialize({requireAllSignatures:false})),simulation=await connection.simulateTransaction(versioned,{commitment:'confirmed',minContextSlot:slot,sigVerify:false,replaceRecentBlockhash:false});
   assert(simulation?.context?.slot>=slot&&simulation.value?.err===null,'Exact X wallet-approved transaction simulation failed.');
   await current();await policy.assertFreshAuthorization?.();fresh(started);
   const signingToken=randomUUID();await change(stage.phase,(_all,active)=>{assert(active?.state==='wallet-approved'&&active.walletSignedTransaction===signed&&!active.signingToken&&!active.transactionBase64);active.state='signing';active.signingToken=signingToken;},{freshEligibility:true});
   let archivePermit=null,signCheck=null;
   try{
    if(qa){const actor=actors.get(stage.phase),intent=nativeIntent(stage.phase,{request:saved.request,walletSignedTransaction:signed});
     if(qaSourceFileStore)archivePermit=await qa.reserveFileWritePermit({actorToken:actor,archiveIntent:intent,rewardStore:qaSourceFileStore});
     const observed=await qa.observeActor(actor);await current();fresh(started);signCheck=await qa.beforeSign(actor,{nativeIntent:intent,observed});
    }else await current();
    await policy.assertFreshAuthorization?.();fresh(started);if(signCheck)signCheck();
   }catch(error){
    if(archivePermit)abandonUnsignedQaRewardFileArchive({rewardStore:qaSourceFileStore,permit:archivePermit});
    throw error;
   }
   if(archivePermit)markQaRewardFileArchiveSigning({rewardStore:qaSourceFileStore,permit:archivePermit});
   await generationBoundary.current(generationScope,{phase:'sign',messageHash:digest(walletTx.serializeMessage())});
   await signTransaction(walletTx,[authority],{mode:'partial'});
   // Archive before any awaited post-sign check, even if the work window ended.
   const bytes=walletTx.serialize({requireAllSignatures:false,verifySignatures:false}),attempt={...saved,state:'signed-unverified',signingToken,walletSignedTransaction:signed,transactionBase64:bytes.toString('base64'),signature:bs58.encode(walletTx.signature),
    messageHash:digest(walletTx.serializeMessage()),blockhash:walletTx.recentBlockhash,lastValidBlockHeight,feeLamports:fee.value,rentLamports,observationSlot:slot};
   await change(stage.phase,(all,active)=>{assert(active?.signingToken===signingToken&&active.state==='signing'&&!active.transactionBase64);all[stage.phase]=attempt;},{archive:true,...(archivePermit?{fileMutationPermit:archivePermit}:{})});
   policy.requireOriginal(attempt);
   if(qa)await qa.bindArchived(actors.get(stage.phase),{signature:attempt.signature,messageHash:attempt.messageHash,wireHash:digest(bytes)});
   await change(stage.phase,(_all,active)=>{assert(active?.transactionBase64===attempt.transactionBase64&&active.state==='signed-unverified');active.state='signed';});
   await current();const finalValidity=await connection.isBlockhashValid(attempt.blockhash,{commitment:'confirmed',minContextSlot:slot});
   assert(finalValidity?.value===true&&finalValidity.context?.slot>=slot);await policy.assertFreshAuthorization?.();fresh(started);
   await change(stage.phase,(_all,active)=>{assert(active?.transactionBase64===attempt.transactionBase64&&!active.transportIntent);active.transportIntent=true;},{freshEligibility:true});fresh(started);
   let transportCheck=null;
   if(qa){const actor=actors.get(stage.phase),observed=await qa.observeActor(actor);await current();const valid=await connection.isBlockhashValid(attempt.blockhash,{commitment:'confirmed',minContextSlot:slot});assert(valid?.value===true&&valid.context?.slot>=slot);fresh(started);
    transportCheck=await qa.beforeTransport(actor,{nativeIntent:nativeIntent(stage.phase,{request:attempt.request,walletSignedTransaction:attempt.walletSignedTransaction,original:attempt}),observed});}
   await policy.assertFreshAuthorization?.();fresh(started);if(transportCheck)transportCheck();
   await generationBoundary.current(generationScope,{phase:'send',messageHash:attempt.messageHash,wireHash:digest(bytes)});
   try{const signature=await connection.sendRawTransaction(bytes,{skipPreflight:false,preflightCommitment:'confirmed',maxRetries:0});assert(signature===attempt.signature);}catch{/* Unknown outcome retains the same original. */}
   // Wait here for finality (re-sending the same bytes if dropped) instead of failing at once.
   if(!qa)await awaitXOriginalLanding({connection,attempt:{...attempt,transportIntent:true},guard:freshTransport,resend:!generationBoundary.selected()});
   const proof=await reconcile(stage.phase);return proof.signature;
  }catch(error){throw await retainFeeSummary(error);}finally{running=false;}
 }
 async function commitVerifiedPhaseMetadata(phase,mutator){
  const sourceScope=await admitGeneration();
  assert(qaSourceFileStore&&['cycle','payout'].includes(phase)&&typeof mutator==='function');
  if(!qa)return generationScopedRewardStore(qaSourceFileStore,generationBoundary,sourceScope).transaction(mutator);
  const completion=completions.get(phase),actor=completion?.actor||await actorFor(phase),row=actor?await actorState(actor):null;
  if(!completion||row?.status==='finalized'){
   const before=await qaSourceFileStore.read(),draft=structuredClone(before),result=await mutator(draft);
   assert.equal(allocationAuditHash(draft),allocationAuditHash(before),'Original-only metadata recovery cannot create a new publication.');return result;
  }
  const result=await commitQaRewardFileActorMutation({rewardStore:qaSourceFileStore,actor,mutator});await qa.completeOriginal(actor,completion.proof);completions.delete(phase);return result;
 }
 return Object.freeze({context,send,sendApprovedPresigned,reconcile,reconcileAll,feeSummary,commitVerifiedPhaseMetadata,async pendingRequest(){for(const phase of policy.phases){const saved=await read(phase);if(saved?.state==='awaiting-wallet'){const request=await approvalRequest(saved);requireFreshPreparation();return request;}}return null;}});
}

// Fixed funded-X wrapper. Verifier callbacks come from maintained modules and
// internal factories, never request JSON, environment flags or approval booleans.
export function createXWalletRewardTransport({connection,store,plan,context,authority,assertCurrent,requestApproval,readOuterUserFees=null,now=Date.now,qaFacade,generation,applicationStore,generationRewardStore,generationPermit,generationOriginal}){
 const archiveStore=capturedGenerationRewardStore(store);
 const validateContext=()=>assert.deepEqual(xWalletContext(plan,context),context);
 const row=state=>{const saved=state.schedules?.[plan.id];assert(saved&&xWalletContext(saved,context).hash===context.hash,'X source or receiving wallet changed.');return saved;};
 const storage={assertContext:async()=>{row(await store.read());},readStage:async phase=>row(await store.read()).xWalletAttempts?.[phase],
  changeStage:(phase,mutate,options)=>{const work=state=>{const saved=row(state);saved.xWalletAttempts||={};return mutate(saved.xWalletAttempts,saved.xWalletAttempts[phase]);};
   if(options?.fileMutationPermit)return commitQaRewardFileArchive({rewardStore:store,permit:options.fileMutationPermit,mutator:work});
   if(options?.qaActor)return commitQaRewardFileActorMutation({rewardStore:store,actor:options.qaActor,mutator:work});return (options?.archive?archiveStore:store).transaction(work);}};
 const policy={validateContext,phases:['vault','reserve','cycle','payout'],presign:true,
  readOuterUserFees,
  priorWalletFeeProofs:plan.xClaim.fundingFeeProofs??plan.xClaim.knownFundingFeeProofs??[],priorWalletFeeCoverage:plan.xClaim.fundingFeeProofs===undefined?'incomplete':'complete',
  inspectStage:transaction=>inspectXWalletStage(transaction,{plan,context}),requireOriginal:attempt=>requireXWalletOriginal(attempt,{plan,context}),
  verifyReceipt:attempt=>verifyXWalletReceipt({connection,plan,context,attempt}),
  approvalDetails:{mint:plan.mint,amountLamports:plan.manifest.totalAmount,grossRewardLamports:plan.manifest.totalAmount,principalPayer:'reward-vault'}};
 return createXWalletPhaseTransport({connection,storage,policy,context,authority,assertCurrent,requestApproval,now,qaFacade,qaSourcePlan:plan,qaSourceFileStore:store,generation,applicationStore,generationRewardStore:generationRewardStore||store,generationPermit,generationOriginal});
}
