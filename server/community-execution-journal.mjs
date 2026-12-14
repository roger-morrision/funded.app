import {randomUUID} from 'node:crypto';
import bs58 from 'bs58';
import {PublicKey,VersionedTransaction} from '@solana/web3.js';
import {allocationAuditHash} from './allocation-audit-hash.mjs';
import {DEVNET_GENESIS_HASH} from './automatic-reward-chain.mjs';
import {signTransaction} from './transaction-signing.mjs';
import {requireGenerationFinancialBoundary,generationBoundaryHash,generationBoundaryWirePins} from './devnet-generation-financial-boundary.mjs';
import {boundedCommunityDebit,createCommunityPayerReservations,releaseCommunityReservation} from './community-payer-reservations.mjs';
import {communityMintDebitProof} from './community-mint-budget.mjs';
import {enforceCommunityQaArchiveBarrier} from './community-qa-archive-barrier.mjs';

const BUCKET='communityExecutions',RESERVE=3000000000n;
const snapshot=value=>structuredClone(value);
function retiredCommunityOriginal(row,intentHash,key){
  if(row?.status!=='expired-unlanded')return null;
  if(row.intentHash!==intentHash||allocationAuditHash(row.intent)!==intentHash)throw Error('The immutable community execution intent changed.');
  const original=row.retiredOriginal;
  if(original&&(original.intentHash!==intentHash||allocationAuditHash(original)!==row.retiredOriginalHash))throw Error('Retired community original archive changed.');
  return{status:'expired-unlanded',key,signature:original?.signature||row.signature||row.expiredAttempts?.at(-1)?.signature||null,
    originalRetained:Boolean(original?.signedTransaction),replacementAllowed:false,reconciliationOnly:true};
}
// Margin beyond lastValidBlockHeight before a missing receipt counts as final.
export const UNLANDED_MARGIN_BLOCKS=150;
// Never retire a signed/ambiguous attempt on wall-clock expiry. Only durable
// unsigned preparation can be closed without a chain receipt.
export async function retireExpiredUnsignedCommunityExecutions({store,record,now=Date.now}){
  const at=now();
  if(!Number.isSafeInteger(record?.manifest?.expiresAt)||Math.floor(at/1000)<record.manifest.expiresAt)return;
  const actions=new Set(['open',...(record.manifest.leaves||[]).map(leaf=>leaf.recipient)]);
  const retire=state=>{
    for(const action of actions){
      const row=state[BUCKET]?.[`community:${record.mint}:${action}`];
      if(!row||row.signature||row.signedTransaction||!['preparing','preparation-cancelled'].includes(row.status))continue;
      const intent=row.intent;
      if(row.intentHash!==allocationAuditHash(intent)||intent?.cluster!=='devnet'
        ||intent.mint!==record.mint||intent.programId!==record.programId||intent.authority!==record.authority
        ||intent.root!==record.manifest.root||intent.snapshotHash!==record.manifest.snapshotHash||intent.action!==action)
        throw Error('Expired community execution differs from its immutable manifest.');
      releaseCommunityReservation(state,row,{unlanded:true,at});
      row.status='expired-unsigned';row.leaseUntil=0;row.expiredAt=new Date(at).toISOString();
    }
  };
  await store.update(retire);
}
async function unlandable(connection,row){
  if(!Number.isSafeInteger(row.lastValidBlockHeight)||row.lastValidBlockHeight<1)return false;
  const height=await connection.getBlockHeight('finalized');
  if(!Number.isSafeInteger(height)||height<=row.lastValidBlockHeight+UNLANDED_MARGIN_BLOCKS)return false;
  return !await connection.getTransaction(row.signature,{commitment:'finalized',maxSupportedTransactionVersion:1});
}

// Internal worker primitive; never expose prepare/prove callbacks to HTTP input.
// The signed bytes and signature are committed before broadcast. An ambiguous
// outcome can only reconcile those same bytes. Expiry keeps a permanent full
// original archive; it never authorizes another signature for the action key.
export async function executeCommunityJournal({store,connection,key,intent,authority,prepare,prove,
  now=()=>Date.now(),leaseMs=60000,reserveLamports=String(RESERVE),reconcileOnly=false,deferFreshProof=false,expiresAt,generation}){
  intent=structuredClone(intent);
  const ownerApproval=key===`community:${intent?.mint}:approve`&&intent?.action==='approve'&&intent?.kind==='snapshot-approval-v1';
  const closeExecution=key===`community:${intent?.mint}:close`&&intent?.action==='close'&&intent?.kind==='community-close-v1';
  if(!/^community:[1-9A-HJ-NP-Za-km-z]{32,44}:(open|approve|close|[1-9A-HJ-NP-Za-km-z]{32,44})$/.test(key)
    ||(key.endsWith(':approve')||intent?.action==='approve')&&!ownerApproval
    ||(key.endsWith(':close')||intent?.action==='close'||intent?.kind==='community-close-v1')&&!closeExecution
    ||intent?.cluster!=='devnet'||!/^[a-f0-9]{64}$/.test(String(intent.approvedHash))
    ||intent.authority!==undefined&&intent.authority!==String(authority.publicKey)
    ||(!reconcileOnly&&typeof prepare!=='function')||typeof prove!=='function'||BigInt(reserveLamports)<(ownerApproval?500000000n:RESERVE))
    throw new Error('A bounded, approved Devnet community execution is required.');
  if(await connection.getGenesisHash()!==DEVNET_GENESIS_HASH)throw new Error('Community execution requires Devnet.');
  const intentHash=allocationAuditHash(intent),token=randomUUID(),at=now();
  const boundary=(phase,extra={})=>requireGenerationFinancialBoundary({generation,store,mint:intent.mint,operation:'community',intentId:key,intentHash,phase,...extra});
  const deadlinePassed=()=>Number.isSafeInteger(expiresAt)&&Math.floor(now()/1000)>=expiresAt;
  const lookupOnly=()=>reconcileOnly||deadlinePassed();
  const pending=row=>({status:lookupOnly()?'reconciliation-pending':'verification-pending',signature:row.signature,key:row.key});
  const budget=createCommunityPayerReservations({store,connection,key,payer:String(authority.publicKey),intentHash,token,now,reserveLamports,lookupOnly});
  function acquire(state){
    const existing=state[BUCKET]?.[key];
    if(existing&&(existing.intentHash!==intentHash||allocationAuditHash(existing.intent)!==intentHash))
      throw new Error('The immutable community execution intent changed.');
    if(lookupOnly())return {owned:false,row:existing};
    if(existing?.signature||existing?.signingStartedAt!==undefined||existing?.leaseUntil>at)return{owned:false,row:snapshot(existing)};
    enforceCommunityQaArchiveBarrier({state,intent,expiresAt});
    if(existing?.debitReservation)releaseCommunityReservation(state,existing,{unlanded:true,at});
    const row={...existing,key,intent:snapshot(intent),intentHash,status:'preparing',token,leaseUntil:at+leaseMs,
      createdAt:existing?.createdAt||new Date(at).toISOString()};
    (state[BUCKET]||={})[key]=row;return{owned:true,row:snapshot(row)};
  }
  const initial=await store.read(),original=initial[BUCKET]?.[key];
  const retired=retiredCommunityOriginal(original,intentHash,key);if(retired)return retired;
  if(original?.signingStartedAt!==undefined&&!original.signature){if(original.intentHash!==intentHash)throw Error('The immutable community execution intent changed.');return{status:'reconciliation-pending',key};}
  if(!lookupOnly()&&!original?.signature)await boundary('acquire');
  const acquired=lookupOnly()||initial[BUCKET]?.[key]?.signature?acquire(initial):await store.update(acquire);
  let row=acquired.row,freshSigned=false;
  if(!row?.signature&&lookupOnly())return {status:reconcileOnly?'no-saved-signature':'expired',key};
  if(row.evidence!==undefined&&allocationAuditHash(row.evidence)!==row.evidenceHash)
    throw new Error('Saved community execution evidence changed.');
  const reconcile=async current=>{
    // Even a previous success is independently reproved on every caller pass.
    const proof=await prove(snapshot(current));
    if(!proof)return null;
    if(proof.signature!==current.signature||proof.finalized!==true||proof.balanceDeltaVerified!==true)
      throw new Error('Community execution lacks finalized balance-change proof.');
    const native=await communityMintDebitProof({store,connection,row:current});
    if(native.required&&!native.proof)return null;
    if(native.proof&&native.proof.slot!==proof.slot)throw Error('Community mint debit proof bank differs from its delivery proof.');
    return store.update(state=>{
      const active=state[BUCKET]?.[key];
      if(active?.signature!==current.signature||active.intentHash!==intentHash)return null;
      releaseCommunityReservation(state,active,{slot:proof.slot,at:now()});
      const rest=active;
      const verifiedAt=new Date(now()).toISOString();
      state[BUCKET][key]={...rest,status:'finalized',proof:snapshot(proof),...(native.proof?{mintDebitProof:snapshot(native.proof)}:{}),
        finalizedAt:active.finalizedAt||verifiedAt,lastVerifiedAt:verifiedAt};
      return{status:'finalized',signature:current.signature,key,proof:snapshot(proof)};
    });
  };
  if(row.signature){
    const verified=await reconcile(row);if(verified)return verified;
    const outcome=(await connection.getSignatureStatuses([row.signature],{searchTransactionHistory:true})).value?.[0];
    if(outcome?.confirmationStatus==='finalized'&&outcome.err){
      const native=await communityMintDebitProof({store,connection,row,failed:true});
      if(native.required&&!native.proof)return pending(row);
      if(native.proof&&native.proof.slot!==outcome.slot)throw Error('Community failed debit proof bank differs from its finalized status.');
      await store.update(state=>{const active=state[BUCKET]?.[key];if(active?.signature===row.signature){
        if(native.proof)active.mintDebitProof=snapshot(native.proof);
        releaseCommunityReservation(state,active,{slot:outcome.slot,at:now()});
        active.status='failed-finalized';active.failedAt=new Date(now()).toISOString();
        if(Number.isSafeInteger(outcome.slot)&&outcome.slot>0)active.failedSlot=outcome.slot;}});
      return{status:'failed-finalized',signature:row.signature,key};
    }
    if(outcome?.confirmationStatus==='finalized'||!row.signedTransaction)return pending(row);
    if(lookupOnly())return pending(row);
    await boundary('acquire');
    // Close originals never gain a replacement lifetime or automatic replay.
    // Missing archival proof requires the same original to be reconciled.
    if(closeExecution)return pending(row);
    if(!(await connection.isBlockhashValid(row.blockhash,'finalized')).value){
      if(outcome||!await unlandable(connection,row))return pending(row);
      // Retain every original byte before releasing the expired transport hold.
      // Missing native observations never authorize a replacement signature.
      const retired=await store.update(state=>{
        const active=state[BUCKET]?.[key];
        if(active?.signature!==row.signature||active.intentHash!==intentHash)return false;
        const original=snapshot(active);delete original.expiredAttempts;
        const originalHash=allocationAuditHash(original),expiredAt=new Date(now()).toISOString();
        releaseCommunityReservation(state,active,{unlanded:true,at:now()});
        const {signature,signedTransaction,blockhash,lastValidBlockHeight,evidence,evidenceHash,...rest}=active;
        state[BUCKET][key]={...rest,status:'expired-unlanded',leaseUntil:0,retiredOriginal:original,retiredOriginalHash:originalHash,
          expiredAttempts:[...(active.expiredAttempts||[]),{signature,blockhash,lastValidBlockHeight,expiredAt,original,originalHash,
            ...(active.mintDebitMaximumLamports!==undefined?{mintDebitMaximumLamports:active.mintDebitMaximumLamports,mintDebitQuote:snapshot(active.mintDebitQuote),
              mintDebitMaximumHash:active.mintDebitMaximumHash}:{} )}]};
        return true;
      });
      return retired?retiredCommunityOriginal((await store.read())[BUCKET]?.[key],intentHash,key):pending(row);
    }
  }else{
    if(!acquired.owned)return{status:'preparation-active',key};
    let savedSignature=false;
    try{
    const built=await prepare(snapshot(row));
    if(deadlinePassed())return {status:'expired',key};
    if(!(built?.transaction instanceof VersionedTransaction)||!Number.isSafeInteger(built.lastValidBlockHeight)
      ||built.lastValidBlockHeight<1||!/^(0|[1-9]\d*)$/.test(String(built.estimatedRentLamports)))
      throw new Error('An exact bounded community transaction and rent estimate are required.');
    const tx=built.transaction,signer=new PublicKey(authority.publicKey);
    if(tx.message.header.numRequiredSignatures!==1||!tx.message.staticAccountKeys[0].equals(signer)
      ||tx.serialize().length>1232)throw new Error('The community authority must be the only fee payer and signer.');
    const[fee,valid]=await Promise.all([connection.getFeeForMessage(tx.message,'confirmed'),
      connection.isBlockhashValid(tx.message.recentBlockhash,'finalized')]);
    if(deadlinePassed())return {status:'expired',key};
    if(!valid.value)throw Error('Community execution quote expired.');
    const quote=boundedCommunityDebit(fee.value,built.estimatedRentLamports,token);
    if(ownerApproval&&BigInt(quote.totalLamports)>2000000n)throw Error('Snapshot approval exceeds the 2m debit cap.');
    if(!await budget.reserve({quote}))return{status:deadlinePassed()?'expired':'preparation-superseded',key};
    if(deadlinePassed())return{status:'expired',key};
    enforceCommunityQaArchiveBarrier({state:await store.read(),intent,expiresAt});
    const signing=await store.update(state=>{const active=state[BUCKET]?.[key];
      if(active?.signature||active?.signingStartedAt!==undefined||active?.token!==token||active?.intentHash!==intentHash||active.leaseUntil<=now()||active.debitReservation?.token!==token)return false;
      // Once a signer may have been invoked its exact custody hold never ages
      // out with the unsigned preparation lease. Only native disposition frees it.
      Object.assign(active,{status:'signing',signingStartedAt:now(),leaseUntil:Number.MAX_SAFE_INTEGER,unsignedMessageBase64:Buffer.from(tx.message.serialize()).toString('base64'),blockhash:tx.message.recentBlockhash,lastValidBlockHeight:built.lastValidBlockHeight});return true;
    });
    if(!signing)return{status:'preparation-superseded',key};
    await boundary('sign',{messageHash:generationBoundaryHash(tx.message.serialize())});
    await signTransaction(tx,[authority]);
    const signedTransaction=Buffer.from(tx.serialize()).toString('base64'),signature=bs58.encode(tx.signatures[0]);
    const saved=await store.update(state=>{
      const active=state[BUCKET]?.[key];
      if(active?.signature||active?.token!==token||active?.intentHash!==intentHash
        ||active.debitReservation?.token!==token)return null;
      return state[BUCKET][key]={...active,status:'verification-pending',signature,signedTransaction,
        ...(built.evidence===undefined?{}:{evidence:snapshot(built.evidence),evidenceHash:allocationAuditHash(built.evidence)}),
        blockhash:tx.message.recentBlockhash,lastValidBlockHeight:built.lastValidBlockHeight,
        preparedAt:new Date(now()).toISOString()};
    });
    if(!saved)return{status:'preparation-superseded',key};row=snapshot(saved);savedSignature=true;freshSigned=true;
    }finally{if(!savedSignature&&(await store.read())[BUCKET]?.[key]?.signingStartedAt===undefined)await budget.releaseUnsigned();}
  }
  // RPC, quoting and signing may have crossed the deadline since the first read.
  if(lookupOnly())return pending(row);
  // Fresh finalized bank plus all concurrent unresolved fee/rent liabilities.
  // Existing signatures are never requoted or replaced by this reserve check.
  if(!await budget.reserve({signature:row.signature}))return pending(row);
  if(lookupOnly())return pending(row);
  enforceCommunityQaArchiveBarrier({state:await store.read(),intent,expiresAt});
  await boundary('send',generationBoundaryWirePins(generation,row.signedTransaction));
  // Saved signed bytes are immutable. Neither a timeout nor a process restart
  // authorizes a fresh signature, quote, X post, or debit for this action key.
  try{
    const sent=await connection.sendRawTransaction(Buffer.from(row.signedTransaction,'base64'),
      {skipPreflight:false,preflightCommitment:'confirmed',maxRetries:0});
    if(sent!==row.signature)throw new Error('RPC returned a different community signature.');
    // An exact acknowledgement is submission evidence only. Keep the durable
    // bytes and reservation until a later pass obtains the complete proof.
    if(deferFreshProof===true&&freshSigned&&intent.action!=='open'&&!key.endsWith(':open'))return pending(row);
  }catch(error){
    // Even explicit RPC errors are reconciled, never assumed to mean no debit.
    // The reason is logged (no URLs) so a transaction that never lands can be diagnosed.
    console.error(JSON.stringify({event:'community_send_failed',key,signature:row.signature,
      reason:String(error?.message||error).replace(/https?:\/\/[^\s"']+/g,'[redacted-url]').slice(0,300)}));
  }
  return await reconcile(row)||pending(row);
}
