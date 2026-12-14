import assert from 'node:assert/strict';
import {PublicKey,Transaction,VersionedTransaction} from '@solana/web3.js';
import {bondingCurvePda} from '@pump-fun/pump-sdk';
import {requirePostgresStoreIdentity} from './postgres-store.mjs';
import {requireDevnetGenerationAdmission,assertDevnetGenerationSourcePermit} from './devnet-generation-admission.mjs';
import {createPairedClaimJournal,consumePairedSigningTicket,consumePairedTransportPermit} from './paired-claim-journal.mjs';
import {requirePairedClaimOriginal,requirePairedClaimBefore,buildPairedClaimTransaction,pairedClaimDigest} from './paired-claim-intent.mjs';
import {quotePairedClaimCosts} from './paired-claim-costs.mjs';
import {verifyPairedClaimPhase,verifyPairedClaimSourceEvidence} from './paired-claim-native-proof.mjs';
import {requirePairedClaimCurve} from './paired-claim-preparation.mjs';
import {signTransaction} from './transaction-signing.mjs';
import {trackProcessOperation} from './process-lifecycle.mjs';

const pins=(row,phase)=>({generationId:row.generationId,intentId:row.intentId,phase});
function view(row,phase,status){
 const saved=row.phases[phase],verified=saved?.proof,paid=verified&&(phase==='funding'&&row.intent.kind!=='x'||phase==='payout'&&row.intent.kind==='x');
 return{status:status||(paid?'paid':verified&&phase==='funding'?'funded':verified?'verified':'verification-pending'),...pins(row,phase),
  mint:row.intent.mint,quoteMint:row.intent.quoteMint,decimals:row.intent.decimals,intendedAmountUnits:row.intent.amountUnits,
  ...(paid?{amountUnits:verified.amountUnits}:{}),...(saved?.original?{signature:saved.original.signature}:{}),
  financialAdmission:false,replacementAllowed:false};
}

export function createPairedClaimTransport({store,connection,generation=null,rewardStore,authority}){
 requirePostgresStoreIdentity(store);const journal=createPairedClaimJournal({store,connection});let stopped=false;const active=new Set();
 const run=(name,work)=>{const pending=trackProcessOperation(name,work);active.add(pending);void pending.then(()=>active.delete(pending),()=>active.delete(pending));return pending;};
 const check=()=>{requirePostgresStoreIdentity(store);assert(!stopped,'Paired transport admission stopped.');};
 async function rowOf(p){requirePostgresStoreIdentity(store);const row=await journal.readIntent(p);assert(row?.phases?.[p.phase],'Saved paired phase required.');return row;}
 function scope(row,phase,operation){const saved=row.phases[phase];return{source:{kind:'protected-v3-launch',mint:row.intent.mint},operation,
  intentId:row.intentId,intentHash:row.intentHash,phase,messageHash:saved.messageHash,...(operation==='paired-claim-send'?{wireHash:saved.original.wireHash}:{})};}
 async function sourcePermit(row,phase,operation){
  check();requireDevnetGenerationAdmission(generation);generation.assertStoreBindings({store,...(rewardStore?{rewardStore}:{})});
  await generation.assertReleaseCurrent();check();const request=scope(row,phase,operation),permit=await generation.requireSource(request);check();
  await assertDevnetGenerationSourcePermit({generation,permit,...request,store,...(rewardStore?{rewardStore}:{})});check();return{permit,request};
 }
 async function current(admission){
  check();await generation.assertReleaseCurrent();await assertDevnetGenerationSourcePermit({generation,...admission.request,permit:admission.permit,store,...(rewardStore?{rewardStore}:{})});check();
 }
 async function lifetime(row,phase){
  const saved=row.phases[phase],minimum=Math.max(saved.before.slot,row.intent.contextSlot);
  const [valid,height]=await Promise.all([connection.isBlockhashValid(saved.before.blockhash,{commitment:'finalized',minContextSlot:minimum}),connection.getBlockHeight({commitment:'finalized',minContextSlot:minimum})]);check();
  assert(valid?.value===true&&Number.isSafeInteger(valid.context?.slot)&&valid.context.slot>=minimum&&Number.isSafeInteger(height)&&height<=saved.before.lastValidBlockHeight,'Saved paired blockhash lifetime expired.');return Math.max(minimum,valid.context.slot);
 }
 async function preflight(row,phase,{signed=false}={}){
  const saved=row.phases[phase],minimum=await lifetime(row,phase),curve=String(bondingCurvePda(new PublicKey(row.intent.mint))),addresses=[...new Set([...Object.keys(saved.before.accounts),curve])];
  const read=await connection.getMultipleAccountsInfoAndContext(addresses.map(a=>new PublicKey(a)),{commitment:'finalized',minContextSlot:minimum});check();
  assert(Number.isSafeInteger(read?.context?.slot)&&read.context.slot>=minimum&&read.value?.length===addresses.length,'Fresh paired account context required.');
  requirePairedClaimCurve(read.value[addresses.indexOf(curve)],row.intent);
  const snapshot=a=>a?{owner:String(a.owner),executable:a.executable,lamports:String(a.lamports),dataBase64:Buffer.from(a.data).toString('base64')}:null;
  const before={...structuredClone(saved.before),slot:read.context.slot,accounts:Object.fromEntries(addresses.map((a,n)=>[a,snapshot(read.value[n])]))};
  // The same immutable business intent must still fit actual finalized accounts.
  // A new destination ATA may reduce rent, never redirect or increase a debit.
  requirePairedClaimBefore({intent:row.intent,phase,before});
  const rent=await Promise.all(before.rentExempt.map(async item=>({space:item.space,lamports:String(await connection.getMinimumBalanceForRentExemption(item.space,'finalized'))})));check();before.rentExempt=rent;
  const transaction=saved.original?requirePairedClaimOriginal({intent:row.intent,phase,before:saved.before,original:saved.original}).transaction:
   saved.walletApproval?Transaction.from(Buffer.from(saved.walletApproval.transactionBase64,'base64')):null;
  // Setup originals can be reconstructed before their one signing reservation.
  const unsigned=transaction||buildPairedClaimTransaction({intent:row.intent,phase,before:saved.before});
  const fee=await connection.getFeeForMessage(unsigned.compileMessage(),'finalized');check();
  assert(Number.isSafeInteger(fee?.context?.slot)&&fee.context.slot>=read.context.slot&&Number.isSafeInteger(fee.value)&&fee.value>0&&String(fee.value)===saved.before.networkFeeLamports,'Exact paired network fee changed.');before.networkFeeLamports=String(fee.value);
  const actual=quotePairedClaimCosts({intent:row.intent,phase,before}),reserved=saved.costQuote||quotePairedClaimCosts({intent:row.intent,phase,before:saved.before});
  for(const item of actual.rentItems)assert(reserved.rentItems.some(prior=>pairedClaimDigest(prior)===pairedClaimDigest(item)),'Exact paired rent quote changed.');
  assert(BigInt(actual.maximumAuthorityDebitLamports)<=BigInt(reserved.maximumAuthorityDebitLamports)&&BigInt(actual.maximumWalletDebitLamports)<=BigInt(reserved.maximumWalletDebitLamports),'Paired fee/rent exceeds saved reservation.');
  const backing=await verifyPairedClaimSourceEvidence({connection,intent:row.intent,before:saved.before});check();
  assert(backing?.intentHash===row.intentHash&&backing.sourceMembershipHash===pairedClaimDigest(row.intent.sourceMembership),'Native paired source evidence changed.');
  if(signed){
   const sim=await connection.simulateTransaction(VersionedTransaction.deserialize(Buffer.from(saved.original.transactionBase64,'base64')),{commitment:'finalized',minContextSlot:fee.context.slot,sigVerify:true,replaceRecentBlockhash:false});check();
   assert(Number.isSafeInteger(sim?.context?.slot)&&sim.context.slot>=fee.context.slot&&sim.value?.err===null,'Exact paired original simulation failed.');
  }
  return fee.context.slot;
 }
 async function reconcile(p){
  let row=await rowOf(p),saved=row.phases[p.phase];
  if(!saved.original&&saved.signing&&saved.walletApproval){
   // Funding's fee payer already signed the exact message, so that immutable
   // first signature can recover returned native bytes after a signer ACK loss.
   // Setup with an unknown authority signature remains original-only unknown.
   let original;
   try{
    const native=await connection.getTransaction(saved.walletApproval.signature,{commitment:'finalized',maxSupportedTransactionVersion:1});
    if(native&&native.transaction.signatures[0]===saved.walletApproval.signature&&native.transaction.message.accountKeys
      &&!(native.meta?.loadedAddresses?.writable?.length||native.meta?.loadedAddresses?.readonly?.length)){
     const transaction=Transaction.populate(native.transaction.message,native.transaction.signatures);
     const candidate={transactionBase64:transaction.serialize({requireAllSignatures:false,verifySignatures:false}).toString('base64')};
     const checked=requirePairedClaimOriginal({intent:row.intent,phase:p.phase,before:saved.before,original:candidate});
     if(checked.cryptographicallyComplete)original=candidate;
    }
   }catch{/* Unknown or contrary native bytes never obtain another signer. */}
   if(original){row=await journal.archiveSigned({...pins(row,p.phase),reservationId:saved.signing.reservationId,original});saved=row.phases[p.phase];}
  }
  if(!saved.original)return view(row,p.phase);
  const proof=await verifyPairedClaimPhase({connection,intent:row.intent,phase:p.phase,before:saved.before,original:saved.original,
   expectedContext:Object.fromEntries(['cluster','genesisHash','programId','programDataSha256','authority'].map(k=>[k,row.intent[k]]))});
  if(!proof)return view(row,p.phase,'verification-pending');
  row=await journal[row.intent.kind==='x'&&p.phase==='funding'?'publishPairedXEntitlement':'publishVerified']({...pins(row,p.phase),expectedRevision:row.revision,proof});
  return view(row,p.phase);
 }
 async function execute(p){
  // No label, optional callback or copied generation can reach signing/send.
  requireDevnetGenerationAdmission(generation);check();let row=await rowOf(p),saved=row.phases[p.phase];
  if(saved.proof||saved.transport)return reconcile(p);
  if(saved.signing&&!saved.original)return view(row,p.phase,'reconciliation-only');
  if(p.walletApproval!==undefined){
   assert.equal(p.phase,'funding');row=await journal.retainWalletApproval({...pins(row,p.phase),expectedRevision:row.revision,transactionBase64:p.walletApproval});saved=row.phases[p.phase];
  }
  if(!saved.original){
   const admitted=await sourcePermit(row,p.phase,'paired-claim-sign');await preflight(row,p.phase);await current(admitted);
   const reserved=await journal.reserveSigning({...pins(row,p.phase),expectedRevision:row.revision,messageHash:saved.messageHash,costQuote:quotePairedClaimCosts({intent:row.intent,phase:p.phase,before:saved.before})});
   await lifetime(row,p.phase);await current(admitted);
   consumePairedSigningTicket(reserved.ticket,{intentId:row.intentId,phase:p.phase,messageHash:saved.messageHash});
   assert(String(authority?.publicKey)===row.intent.authority,'Paired authority differs from saved intent.');
   const transaction=saved.walletApproval?Transaction.from(Buffer.from(saved.walletApproval.transactionBase64,'base64')):buildPairedClaimTransaction({intent:row.intent,phase:p.phase,before:saved.before});
   let signingError;
   try{await signTransaction(transaction,[authority],{mode:'partial'});}catch(error){signingError=error;}
   // Archive a complete late result BEFORE freshness/admission awaits or errors.
   const original={transactionBase64:transaction.serialize({requireAllSignatures:false,verifySignatures:false}).toString('base64')};
   const checked=requirePairedClaimOriginal({intent:row.intent,phase:p.phase,before:saved.before,original});
   assert(checked.cryptographicallyComplete,'Authority signing result is unknown; original-only reconciliation required.');
   row=await journal.archiveSigned({...pins(row,p.phase),ticket:reserved.ticket,original});saved=row.phases[p.phase];if(signingError)throw signingError;
  }
  const admitted=await sourcePermit(row,p.phase,'paired-claim-send'),minimum=await preflight(row,p.phase,{signed:true});
  const observed=await connection.getSignatureStatuses([saved.original.signature],{searchTransactionHistory:true});check();
  assert(observed?.context?.slot>=minimum&&observed.value?.length===1,'Fresh original signature status unavailable.');
  if(observed.value[0]!==null)return reconcile(p);
  await current(admitted);const reserved=await journal.reserveTransport({...pins(row,p.phase),expectedRevision:row.revision,wireHash:saved.original.wireHash});
  await lifetime(row,p.phase);await current(admitted);
  const original=consumePairedTransportPermit(reserved.permit,{intentId:row.intentId,phase:p.phase,wireHash:saved.original.wireHash});
  try{
   const signature=await connection.sendRawTransaction(Buffer.from(original.original.transactionBase64,'base64'),{maxRetries:0,skipPreflight:false,preflightCommitment:'finalized',minContextSlot:minimum});
   assert.equal(signature,saved.original.signature,'RPC returned another original signature.');await journal.markTransportOutcome({permit:reserved.permit,status:'submitted'});
  }catch(error){try{await journal.markTransportOutcome({permit:reserved.permit,status:'uncertain'});}catch{}throw error;}
  return reconcile(p);
 }
 return Object.freeze({
  execute:p=>run('paired-exact-original-transport',()=>execute(p)),
  reconcile:p=>run('paired-original-reconciliation',()=>reconcile(p)),
  retainOriginal:p=>run('paired-late-original',async()=>{await journal.archiveSigned(p);return reconcile(p);}),
  stop(){stopped=true;journal.stop();},async drain(){while(active.size)await Promise.allSettled([...active]);await journal.drain();},
 });
}
