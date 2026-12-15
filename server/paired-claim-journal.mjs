// Durable engineering reservations never grant generation/source admission.
import assert from 'node:assert/strict';
import {randomUUID} from 'node:crypto';
import {isDeepStrictEqual} from 'node:util';
import {PublicKey} from '@solana/web3.js';
import * as postgresFactory from './postgres-store.mjs';
import {processLifecycle} from './process-lifecycle.mjs';
import {pairedClaimDigest,pairedClaimExact,pairedClaimUnits,requirePairedClaimIntent,buildPairedClaimTransaction,requirePairedClaimOriginal} from './paired-claim-intent.mjs';
import {requirePairedLiveCosts} from './paired-claim-costs.mjs';
import {requireVerifiedPairedPhase} from './paired-claim-native-proof.mjs';
import {requireDevnetGenerationAdmission} from './devnet-generation-admission.mjs';
import {pairedExpiryObserved,pairedUnsignedOnly,pairedFailureEvidence,readPairedFundingArchive} from './custody-paired-source.mjs';
import {requireCustodyNativeTerminal} from './custody-native-proof.mjs';
import {buildPairedXContext,requirePairedXContext} from './paired-x-context.mjs';

const transitions=new WeakSet(),signingTickets=new WeakMap(),transportPermits=new WeakMap();
const mutation=work=>{transitions.add(work);return work;};
export function requirePairedJournalMutation(work){assert(transitions.has(work),'An owned paired journal transition is required.');}
function consume(map,capability,pins,label){
 const saved=map.get(capability);assert(saved,`An owned paired ${label} is required.`);
 saved.check();const required=map===signingTickets?['intentId','phase','messageHash']:['intentId','phase','wireHash'];
 assert(pins&&required.every(name=>Object.hasOwn(pins,name)),'Exact paired capability pins are required.');
 for(const name of Object.keys(pins||{}))assert.equal(saved.descriptor[name],pins[name],`Paired ${label} pins differ.`);
 assert(!saved.used,`Paired ${label} was already consumed.`);saved.used=true;
 return structuredClone(saved.descriptor);
}
export const consumePairedSigningTicket=(ticket,pins)=>consume(signingTickets,ticket,pins,'signing ticket');
export const consumePairedTransportPermit=(permit,pins)=>consume(transportPermits,permit,pins,'transport permit');
const identity=p=>{assert(typeof p.generationId==='string'&&/^[a-zA-Z0-9_-]{1,96}$/.test(p.generationId));assert(/^[a-f0-9]{64}$/.test(p.intentId));return{generationId:p.generationId,intentId:p.intentId};};
const downstream=name=>['reserve','cycle','payout'].includes(name);
const phaseOf=(row,name)=>{assert(['automation','vault','funding'].includes(name)||downstream(name),'Unsupported paired phase.');const phase=row.phases[name];assert(phase,'Paired phase has no saved preparation.');return phase;};
const cas=(row,revision)=>assert(Number.isSafeInteger(revision)&&row.revision===revision,'Stale paired revision.');
const advance=row=>{row.revision++;return row;};
const originalRecord=(original,checked)=>({transactionBase64:original.transactionBase64,messageHash:checked.messageHash,wireHash:checked.wireHash,signature:checked.signature});
const scopeOf=row=>({...identity(row),authority:row.intent.authority,resourceKey:row.resourceKey});
const closed=row=>['paid','failed','expired'].includes(row.status);
const terminalSlot=rows=>rows.reduce((slot,row)=>Math.max(slot,...Object.values(row.phases).map(p=>p.proof?.transactionSlot||0)),0);
function holdTotal(rows,observationSlot){
 let total=0n;
 for(const row of rows)for(const phase of Object.values(row.phases))if(phase.signing){
  // A native proof releases only its phase's hold, and only in a balance
  // observation that includes that transaction. Unknown never releases.
  if(phase.proof&&phase.proof.transactionSlot<=observationSlot)continue;
  total+=BigInt(phase.signing.maximumAuthorityDebitLamports);
 }
 return total;
}
function assertPriorSignatures(prior,after){
 for(const signature of prior.transaction.signatures)if(signature.signature){
  const current=after.transaction.signatures.find(s=>s.publicKey.equals(signature.publicKey));
  assert(current?.signature&&Buffer.from(current.signature).equals(Buffer.from(signature.signature)),'Existing paired wallet/authority signature cannot change.');
 }
}
function requireProofCosts(phase,proof,intent){
 const costs=proof.costs,quote=phase.costQuote;assert(quote&&costs?.beforeHash===phase.beforeHash,'Native proof belongs to a different saved before preparation/cost quote.');
 const fixed=value=>Object.fromEntries(Object.entries(value).filter(([key])=>!['rentItems','walletRentLamports','authorityRentLamports'].includes(key)));
 assert.deepEqual(fixed(costs),fixed(quote),'Native proof cost reservation differs.');assert.equal(costs.rentItems.length,quote.rentItems.length);
 for(let n=0;n<quote.rentItems.length;n++){
  const {lamports,...actual}=costs.rentItems[n],{lamports:maximum,...expected}=quote.rentItems[n];
  if(quote.version===2&&expected.kind==='destination-ata'&&Object.hasOwn(actual,'prefundedLamports')){
   const old=pairedClaimUnits(actual.prefundedLamports,true),limit=pairedClaimUnits(maximum,true);
   assert.equal(lamports,String(limit>old?limit-old:0n),'Native paired ATA top-up differs.');
   delete actual.prefundedLamports;
  }else assert(lamports===maximum||expected.kind==='destination-ata'&&lamports==='0','Native proof rent reservation differs.');
  assert.deepEqual(actual,expected,'Native proof rent identity differs.');
 }
 const sum=payer=>String(costs.rentItems.filter(item=>item.payer===payer).reduce((n,item)=>n+BigInt(item.lamports),0n));
 assert.equal(costs.walletRentLamports,sum(intent.wallet));assert.equal(costs.authorityRentLamports,sum(intent.authority));
}
function requireXPreparation(row,phase,before){
 if(!downstream(phase))return;
 assert(row.intent.kind==='x'&&row.phases.funding?.proof&&row.plan?.contextHash,'Native paired X funding/entitlement is required before downstream phases.');
 const x=before.pairedX;assert(x,'Typed paired X preparation required.');
 assert.deepEqual(x.fundingBefore,row.phases.funding.before,'Paired X original funding preparation differs.');assert.deepEqual(x.fundingOriginal,row.phases.funding.original,'Paired X original funding bytes differ.');
 assert.equal(requirePairedXContext(x.context,{intent:row.intent}).contextHash,row.plan.contextHash,'Paired X funding context differs.');assert.equal(x.contextHash,row.plan.contextHash);
 assert.equal(x.context.fundingProofHash,row.phases.funding.proof.proofHash);
 if(phase==='payout')assert(row.phases.cycle?.proof,'A native verified cycle is required before payout phase.');
 // Cycle may reuse an existing canonical reserve; the pure builder validates
 // its exact account, and transport must re-read it natively before signing.
 if(phase==='cycle')assert(row.phases.reserve?.proof||before.accounts[x.context.addresses.reserve],'Native reserve dependency is required before cycle phase.');
}

export function createPairedClaimJournal({store,connection,now=Date.now}){
 assert(typeof postgresFactory.requireOwnedPairedClaimRepository==='function','Actual owned PostgreSQL paired factory integration is required.');
 const repo=postgresFactory.requireOwnedPairedClaimRepository(store),owner={};
 let stopped=false;const active=new Set();
 const check=()=>{postgresFactory.requireOwnedPairedClaimRepository(store);repo.check();};
 const run=(name,work)=>{const pending=processLifecycle.runOperation('paired-claim-'+name,async()=>{check();return work();});active.add(pending);void pending.then(()=>active.delete(pending),()=>active.delete(pending));return pending;};
 const accepting=()=>assert(!stopped,'Paired journal admission is stopped.');
 const read=async p=>{const row=await repo.read(identity(p));if(row){requirePairedClaimIntent(row.intent);assert.equal(row.intentHash,pairedClaimDigest(row.intent));}return row;};
 async function durable(scope,work){
  const expected=await repo.transact(scope,mutation(work));
  try{
   check();const current=await repo.read(identity(expected));check();
   assert(isDeepStrictEqual(current,expected),'Paired committed archive readback differs; reconciliation required.');
   return current;
  }catch(error){repo.invalidate();throw error;}
 }
 async function owned(p){const row=await read(p);assert(row,'Saved paired intent is required.');return row;}
 async function balance(row,phase){
  assert(typeof connection?.getBalanceAndContext==='function','Contextual paired authority balance is required.');
  const rows=await repo.list({...scopeOf(row),list:true});
  const minimum=Math.max(row.intent.contextSlot,phase.before.slot,terminalSlot(rows));
  const result=await connection.getBalanceAndContext(new PublicKey(row.intent.authority),{commitment:'finalized',minContextSlot:minimum});
  check();assert(Number.isSafeInteger(result?.context?.slot)&&result.context.slot>=minimum&&Number.isSafeInteger(result.value)&&result.value>=0,'Fresh contextual paired authority balance is required.');
  return{slot:result.context.slot,lamports:String(result.value)};
 }
 async function alive(phase){
  assert(typeof connection?.getBlockHeight==='function','Fresh paired block height is required.');
  const height=await connection.getBlockHeight('finalized');check();
  assert(Number.isSafeInteger(height)&&height>=0&&height<=phase.before.lastValidBlockHeight,'Paired original lifetime expired; reconciliation required.');
 }
 function floor(rows,observation,additional=0n){
  assert(terminalSlot(rows)<=observation.slot,'Paired balance predates a newly published native proof.');
  assert(BigInt(observation.lamports)>=3000000000n+holdTotal(rows,observation.slot)+additional,'Protected paired authority balance/floor reservation unavailable.');
 }
 const api={
  readIntent:p=>run('read',()=>read(p)),
  readWalletSummary:p=>run('summary',async()=>{
   assert(typeof p.wallet==='string'&&new PublicKey(p.wallet).toBase58()===p.wallet);
   const rows=await repo.list({...identity({generationId:p.generationId,intentId:'0'.repeat(64)}),wallet:p.wallet});
   return rows.filter(row=>row.intent.kind!=='x'||row.intent.xUserId===p.xUserId).map(row=>({generationId:row.generationId,intentId:row.intentId,revision:row.revision,status:row.status,
    kind:row.intent.kind,mint:row.intent.mint,quoteMint:row.intent.quoteMint,decimals:row.intent.decimals,amountUnits:row.intent.amountUnits,wallet:row.intent.wallet,
    phases:Object.fromEntries(Object.entries(row.phases).map(([name,p])=>[name,{signed:Boolean(p.original),transport:p.transport?.status||null,verified:Boolean(p.proof)}])),financialAdmission:false}));
  }),
  reserveIntent:p=>run('intent',async()=>{
   accepting();const intent=structuredClone(p.intent),valid=requirePairedClaimIntent(intent);assert.equal(p.intentHash,valid.intentHash);
   pairedClaimExact(p.preparation,['phase','before']);const {phase,before}=structuredClone(p.preparation);
   const tx=buildPairedClaimTransaction({intent,phase,before}),messageHash=pairedClaimDigest(tx.serializeMessage());
   const scope={generationId:intent.generationId,intentId:valid.intentHash,authority:intent.authority,resourceKey:valid.resourceKey};
   return durable(scope,({row,rows})=>{
    if(row){assert.deepEqual(row.intent,intent);const existing=row.phases[phase];
     if(existing){assert.deepEqual(existing.before,before,'Saved paired preparation cannot change.');return{row};}
     cas(row,p.expectedRevision);assert(!closed(row),'Closed paired intent cannot prepare a new phase.');
     requireXPreparation(row,phase,before);row.phases[phase]={before,beforeHash:pairedClaimDigest(before),messageHash};return{row:advance(row)};
    }
    assert(!downstream(phase),'Downstream paired X requires a saved native funding phase.');
    assert(!rows.some(r=>r.intent?.withdrawalId===intent.withdrawalId&&r.phases?.funding?.failure),'A failed paired original cannot be reauthorized.');
    assert(!rows.some(r=>r.resourceKey===scope.resourceKey&&!closed(r)),'An unresolved paired category original already owns this resource.');
    return{row:{version:1,...scope,intentHash:valid.intentHash,intent,revision:1,createdAt:now(),status:'prepared',financialAdmission:false,
     phases:{[phase]:{before,beforeHash:pairedClaimDigest(before),messageHash}}}};
   });
  }),
  retainWalletApproval:p=>run('wallet-approval',async()=>{
   const row=await owned(p),phase=phaseOf(row,p.phase);assert.equal(p.phase,'funding','Only funding has wallet approval.');
   const original={transactionBase64:p.transactionBase64},checked=requirePairedClaimOriginal({intent:row.intent,phase:p.phase,before:phase.before,original});
   assert(!checked.cryptographicallyComplete&&checked.missingSigners.length===1&&checked.missingSigners[0]===row.intent.authority,'Exact wallet-only paired approval required.');
   const approval=originalRecord(original,checked);
   return durable(scopeOf(row),({row:current})=>{cas(current,p.expectedRevision);const saved=phaseOf(current,p.phase);
    if(saved.walletApproval){assert.deepEqual(saved.walletApproval,approval);return{row:current};}
    assert(!saved.signing&&!saved.original&&!closed(current),'Wallet approval cannot replace a signed/closed original.');saved.walletApproval=approval;return{row:advance(current)};
   });
  }),
  expireUnsignedFunding:p=>run('unsigned-expiry',async()=>{
   accepting();const row=await owned(p);
   if(!pairedUnsignedOnly(row)||!['creator','referral'].includes(row.intent.kind))return row;
   const generation=p.generation,actual=requireDevnetGenerationAdmission(generation),g=actual.policy.generation;
   assert(actual.store===store&&actual.context.custodyBootstrap&&actual.context.connection===connection
    &&g.generationId===row.generationId&&g.genesisHash===row.intent.genesisHash&&g.deployment.authority===row.intent.authority);
   const funding=row.phases.funding,{before,messageHash}=funding;
   const binding={generationId:g.generationId,generationIdentityDigest:generation.publicDescriptor().generationIdentityDigest,
    genesisHash:g.genesisHash,authority:g.deployment.authority};
   const alias=pairedClaimDigest({domain:'custody-paired-wallet-v1',...binding,intentId:row.intentId,phase:'funding'});
   const {row:sealed,partials}=await postgresFactory.requireOwnedCustodyPreparationRepository(store).read({preparationId:'0'.repeat(64),aliasKeys:[alias]});
   if(partials.length)return row;
   if(sealed){
    assert.deepEqual(sealed.binding,binding);assert.equal(sealed.messageHash,messageHash);
    if(p.preparationId!==undefined)assert.equal(p.preparationId,sealed.preparationId);
   }else{
    // A stop between reserveIntent and the first wallet seal leaves only
    // the initial revision. Never reinterpret a lookup by ID as unsealed.
    if(p.preparationId!==undefined||row.revision!==1)return row;
    assert.equal(requirePairedClaimIntent(row.intent).intentHash,row.intentId);
    assert.equal(row.intent.programId,g.deployment.programId);assert.equal(row.intent.programDataSha256,g.deployment.programDataSha256);
    assert.equal(funding.beforeHash,pairedClaimDigest(before));
    assert.equal(messageHash,pairedClaimDigest(buildPairedClaimTransaction({intent:row.intent,phase:'funding',before}).serializeMessage()));
   }
   await generation.assertReleaseCurrent();
   const config={commitment:'finalized',minContextSlot:before.slot};
   const height=await connection.getBlockHeight(config);
   if(!Number.isSafeInteger(height)||height<=before.lastValidBlockHeight)return row;
   const valid=await connection.isBlockhashValid(before.blockhash,config);
   if(!pairedExpiryObserved(before,height,valid))return row;
   await generation.assertReleaseCurrent();accepting();
   const expiry={preparationId:sealed?.preparationId??null,archiveState:sealed?'sealed':'unsealed',walletAlias:alias,genesisHash:g.genesisHash,messageHash};
   return durable({...scopeOf(row),expiry},({row:current,unsignedUnbound})=>{
    if(!unsignedUnbound||!pairedUnsignedOnly(current))return{row:current};
    cas(current,row.revision);assert.deepEqual(current.phases.funding,funding);
    current.phases.funding.unsignedExpiry={...expiry,blockhash:before.blockhash,lastValidBlockHeight:before.lastValidBlockHeight,
     finalizedBlockHeight:height,invalidAtSlot:valid.context.slot};
    current.status='expired';return{row:advance(current)};
   });
  }),
  // The selected path has one signing/transport owner: the global custody
  // journal. Pin its exact message before reserving there. Never mint a second
  // paired signing ticket, even if either process stops between commits.
  bindCustodyFunding:p=>run('custody-funding',async()=>{
   accepting();const row=await owned(p),saved=await readPairedFundingArchive(store,row,p.preparationId);
   return durable(scopeOf(row),({row:current})=>{
    const phase=phaseOf(current,'funding');assert(current.status==='prepared'&&!phase.signing&&!phase.original&&!phase.proof);
    assert.deepEqual(current.intent,row.intent);assert.deepEqual(phase.before,row.phases.funding.before);
    if(phase.walletApproval)assert.deepEqual(phase.walletApproval,saved.walletApproval);
    if(phase.custody){
     assert.deepEqual(phase.custody,saved.custody);assert.deepEqual(phase.costQuote,saved.costQuote);return{row:current};
    }
    phase.walletApproval=saved.walletApproval;phase.custody=saved.custody;phase.costQuote=saved.costQuote;
    return{row:advance(current)};
   });
  }),
  projectCustodyFunding:p=>run('custody-receipt',async()=>{
   const row=await owned(p),phase=phaseOf(row,'funding'),reservationId=phase.custody?.reservationId;
   assert(reservationId&&!phase.signing&&phase.walletApproval,'Fixed paired custody reservation required.');
   const terminal=requireCustodyNativeTerminal(p.proof,{store,reservationId,generationId:row.generationId,intentHash:row.intentHash,
    phase:'funding',messageHash:phase.messageHash});
   assert(['succeeded','failed'].includes(terminal.outcome));
   const global=await postgresFactory.requireOwnedCustodyReservationRepository(store).read({authority:row.intent.authority,genesisHash:row.intent.genesisHash,reservationId});
   const saved=await readPairedFundingArchive(store,row,phase.custody.preparationId);
   assert.deepEqual(global.request,saved.request);assert.deepEqual(phase.custody,saved.custody);assert.deepEqual(phase.walletApproval,saved.walletApproval);
   assert(global.quote.activeGeneration&&global.terminal?.proofHash===terminal.proofHash&&global.terminal.outcome===terminal.outcome
    &&global.original.signature===terminal.signature&&global.original.wireHash===terminal.wireHash,'Committed native paired custody terminal required.');
   const input=global.request.adapter.input,original={transactionBase64:global.original.transactionBase64};
   const checked=requirePairedClaimOriginal({...input,original});assert(checked.cryptographicallyComplete&&checked.wireHash===terminal.wireHash);
   assertPriorSignatures(requirePairedClaimOriginal({...input,original:phase.walletApproval}),checked);
   if(terminal.outcome==='failed'){
    const failure=pairedFailureEvidence(terminal,phase.costQuote.networkFeeLamports),record=originalRecord(original,checked);
    return durable(scopeOf(row),({row:current})=>{
     const retained=phaseOf(current,'funding');
     assert.deepEqual(retained.custody,saved.custody);assert.deepEqual(retained.walletApproval,saved.walletApproval);
     assert.deepEqual(retained.costQuote,saved.costQuote);assert(!retained.signing&&!retained.proof);
     if(retained.failure){
      assert.equal(current.status,'failed');assert.deepEqual(retained.original,record);assert.deepEqual(retained.failure,failure);return{row:current};
     }
     assert(!closed(current)&&!retained.original);retained.original=record;retained.failure=failure;current.status='failed';return{row:advance(current)};
    });
   }
   const proof=terminal.nativeEvidence;
   assert(proof.amountUnits===row.intent.amountUnits&&proof.recipientOwner===row.intent.wallet&&proof.recipientTokenAccount===row.intent.addresses.recipientToken
    &&proof.quoteMint===row.intent.quoteMint&&proof.tokenProgram===row.intent.tokenProgram&&proof.messageHash===phase.messageHash&&proof.wireHash===checked.wireHash);
   requireProofCosts(phase,proof,row.intent);
   return durable(scopeOf(row),({row:current})=>{
    const retained=phaseOf(current,'funding');
    assert.deepEqual(retained.custody,saved.custody);assert.deepEqual(retained.walletApproval,saved.walletApproval);
    assert.deepEqual(retained.costQuote,saved.costQuote);assert(!retained.signing);
    const record=originalRecord(original,checked);
    if(retained.proof){
     assert(current.status==='paid'&&retained.proof.proofHash===proof.proofHash);assert.deepEqual(retained.original,record);return{row:current};
    }
    assert(!closed(current)&&!retained.original);retained.original=record;retained.proof=proof;current.status='paid';return{row:advance(current)};
   });
  }),
  reserveSigning:p=>run('signing-reservation',async()=>{
   accepting();const row=await owned(p),phase=phaseOf(row,p.phase);cas(row,p.expectedRevision);assert(!closed(row));assert(!phase.signing&&!phase.custody,'Paired authority signing reservation already exists.');
   assert.equal(p.messageHash,phase.messageHash);const costQuote=requirePairedLiveCosts({intent:row.intent,phase:p.phase,before:phase.before});
   assert.deepEqual(p.costQuote,costQuote,'Exact paired cost reservation differs.');
   if(p.phase==='funding')assert(phase.walletApproval,'Original wallet approval required before authority signing.');
   await alive(phase);const observation=await balance(row,phase),reservationId=randomUUID();
   const sharedSetup=['automation','vault','reserve'].includes(p.phase);
   const setupResourceKey=sharedSetup?`paired-setup:v1:${row.generationId}:${row.intent.programId}:${row.intent.mint}:${p.phase}${p.phase==='reserve'?':'+row.intent.quoteMint:''}`:null;
   const committed=await durable({...scopeOf(row),setupResourceKey},({row:current,rows})=>{
    cas(current,p.expectedRevision);const saved=phaseOf(current,p.phase);assert(!closed(current)&&!saved.signing&&!saved.custody&&!saved.original,'Paired signing reservation already exists.');
    requireXPreparation(current,p.phase,saved.before);
    if(sharedSetup)assert(!rows.some(r=>r.intentId!==current.intentId&&r.intent.programId===current.intent.programId&&r.intent.mint===current.intent.mint&&(p.phase!=='reserve'||r.intent.quoteMint===current.intent.quoteMint)&&r.phases[p.phase]?.signing),'Paired setup already has an authority original.');
    floor(rows,observation,BigInt(costQuote.maximumAuthorityDebitLamports));saved.costQuote=costQuote;
    saved.signing={reservationId,messageHash:saved.messageHash,createdAt:now(),maximumAuthorityDebitLamports:costQuote.maximumAuthorityDebitLamports,balanceSlot:observation.slot};current.status='signing';return{row:advance(current)};
   });
   await alive(phase);check();accepting();const ticket=Object.freeze({});
   signingTickets.set(ticket,{owner,used:false,check:()=>{check();accepting();},descriptor:{...identity(row),phase:p.phase,messageHash:phase.messageHash,reservationId,financialAdmission:false}});
   return{row:committed,ticket};
  }),
  archiveSigned:p=>run('archive',async()=>{
   const row=await owned(p),phase=phaseOf(row,p.phase);assert(phase.signing,'Saved signing reservation required before archive.');
   const ticket=signingTickets.get(p.ticket),reservationId=p.reservationId??ticket?.descriptor.reservationId;
   assert(ticket?ticket.owner===owner&&reservationId===ticket.descriptor.reservationId:typeof p.reservationId==='string','Owned ticket or saved reservation identity required for late original retention.');
   assert.equal(reservationId,phase.signing.reservationId,'Saved authority reservation differs.');
   const checked=requirePairedClaimOriginal({intent:row.intent,phase:p.phase,before:phase.before,original:p.original});assert(checked.cryptographicallyComplete,'Complete paired original signatures required.');
   assert.equal(checked.messageHash,phase.messageHash);
   if(phase.walletApproval)assertPriorSignatures(requirePairedClaimOriginal({intent:row.intent,phase:p.phase,before:phase.before,original:phase.walletApproval}),checked);
   const original=originalRecord(p.original,checked);
   return durable(scopeOf(row),({row:current})=>{const saved=phaseOf(current,p.phase);assert.equal(saved.signing.reservationId,reservationId);
    if(saved.original){assert.deepEqual(saved.original,original,'Paired signed original cannot be replaced.');return{row:current};}
    saved.original=original;return{row:advance(current)};
   });
  }),
  reserveTransport:p=>run('transport-reservation',async()=>{
   accepting();const row=await owned(p),phase=phaseOf(row,p.phase);cas(row,p.expectedRevision);assert(phase.original&&phase.signing,'Saved complete paired original required.');
   assert(!phase.transport&&!phase.proof,'Paired transport/send reservation already exists or is verified.');assert.equal(p.wireHash,phase.original.wireHash);
   assert.deepEqual(phase.costQuote,requirePairedLiveCosts({intent:row.intent,phase:p.phase,before:phase.before}),'Exact paired cost reservation differs.');
   requirePairedClaimOriginal({intent:row.intent,phase:p.phase,before:phase.before,original:phase.original});await alive(phase);
   const observation=await balance(row,phase),reservationId=randomUUID();
   const committed=await durable(scopeOf(row),({row:current,rows})=>{cas(current,p.expectedRevision);const saved=phaseOf(current,p.phase);
    assert(!closed(current)&&!saved.transport&&!saved.proof,'Paired transport reservation already exists.');floor(rows,observation);
    saved.transport={reservationId,wireHash:saved.original.wireHash,signature:saved.original.signature,createdAt:now(),status:'reserved'};return{row:advance(current)};
   });
   await alive(phase);check();accepting();const permit=Object.freeze({});
   transportPermits.set(permit,{owner,used:false,check:()=>{check();accepting();},descriptor:{...identity(row),phase:p.phase,wireHash:phase.original.wireHash,reservationId,original:structuredClone(phase.original),maxRetries:0,financialAdmission:false}});
   return{row:committed,permit};
  }),
  markTransportOutcome:p=>run('transport-outcome',async()=>{
   const permit=transportPermits.get(p.permit);assert(permit?.owner===owner&&permit.used,'Consumed owned transport permit required.');assert(['submitted','uncertain'].includes(p.status));
   const row=await owned(permit.descriptor);
   return durable(scopeOf(row),({row:current})=>{const phase=phaseOf(current,permit.descriptor.phase);assert.equal(phase.transport?.reservationId,permit.descriptor.reservationId);
    if(phase.transport.status===p.status)return{row:current};assert.equal(phase.transport.status,'reserved','Paired transport outcome cannot reopen/change.');phase.transport.status=p.status;return{row:advance(current)};
   });
  }),
  publishVerified:p=>run('proof-publication',()=>publish(p,false)),
  publishPairedXEntitlement:p=>run('x-entitlement',()=>publish(p,true)),
  markOutcome:p=>run('pending-outcome',async()=>{
   assert.equal(p.status,'pending','A native branded terminal proof is required; labels cannot close paired originals.');
   assert(typeof p.reason==='string'&&p.reason.length>0&&p.reason.length<=240);const row=await owned(p);
   return durable(scopeOf(row),({row:current})=>{cas(current,p.expectedRevision);assert(!closed(current));current.status='pending';current.pendingReason=p.reason;return{row:advance(current)};});
  }),
  stop(){stopped=true;},async drain(){while(active.size)await Promise.allSettled([...active]);await repo.drain();},
 };
 async function publish(p,pairedX){
  const row=await owned(p),phase=phaseOf(row,p.phase);assert(phase.original,'Archived exact original required before proof publication.');
  assert(pairedX?row.intent.kind==='x'&&p.phase==='funding':!(row.intent.kind==='x'&&p.phase==='funding'),'Paired X funding requires atomic entitlement publication.');
  return durable(scopeOf(row),({row:current})=>{
   cas(current,p.expectedRevision);const saved=phaseOf(current,p.phase),proof=requireVerifiedPairedPhase(p.proof,{generationId:current.generationId,intentHash:current.intentHash,phase:p.phase,
    wireHash:saved.original.wireHash,signature:saved.original.signature,messageHash:saved.original.messageHash});
   assert.equal(proof.messageHash,saved.messageHash);assert.equal(proof.amountUnits,['funding','payout'].includes(p.phase)?current.intent.amountUnits:'0');
   if(downstream(p.phase)){requireXPreparation(current,p.phase,saved.before);assert.equal(proof.pairedXContextHash,current.plan.contextHash);assert.equal(proof.fundingProofHash,current.phases.funding.proof.proofHash);}
   requireProofCosts(saved,proof,current.intent);
   if(saved.proof){
    const stable=value=>Object.fromEntries(Object.entries(value).filter(([key])=>!['programDataContextSlot','accountContextSlot'].includes(key)));
    assert.deepEqual(stable(saved.proof),stable(proof),'Native proof original changed.');return{row:current};
   }saved.proof=proof;
   if(pairedX){
    current.plan=buildPairedXContext({intent:current.intent,fundingProof:p.proof}).plan;current.status='funded';
   }else if(['funding','payout'].includes(p.phase))current.status='paid';else current.status=downstream(p.phase)?'funded':'prepared';
   return{row:advance(current)};
  });
 }
 return Object.freeze(api);
}
