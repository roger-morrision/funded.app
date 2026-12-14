import {refuseSelectedLegacySigner} from './custody-legacy-signer-boundary.mjs';
import{getQaSourceAdmission,qaSourceStore}from'./devnet-qa-source-admission.mjs';
import {randomUUID} from 'node:crypto';
import bs58 from 'bs58';
import {PublicKey,VersionedTransaction} from '@solana/web3.js';
import {allocationAuditHash} from './allocation-audit-hash.mjs';
import {DEVNET_GENESIS_HASH} from './automatic-reward-chain.mjs';
import { signTransaction } from './transaction-signing.mjs';
import {requireGenerationFinancialBoundary,generationBoundaryHash,generationBoundaryWirePins} from './devnet-generation-financial-boundary.mjs';
import {agencyPreparationWait,recordAgencyPreparationFailure} from './agency-preparation-retry.mjs';
import {expiredAgencyAttempt} from './agency-expired-attempt.mjs';

const BUCKET='v3AgencyExecutions',RESERVE=3000000000n;
const snapshot=value=>structuredClone(value);
const pending=row=>({status:'verification-pending',signature:row.signature,key:row.key});
function retiredAgencyOriginal(row,intentHash,key){
  if(row?.status!=='expired-unlanded')return null;
  if(row.intentHash!==intentHash||allocationAuditHash(row.intent)!==intentHash)throw Error('The immutable agency execution intent changed.');
  const original=row.retiredOriginal;
  if(original&&(original.intentHash!==intentHash||allocationAuditHash(original)!==row.retiredOriginalHash))throw Error('Retired agency original archive changed.');
  return{status:'expired-unlanded',key,signature:original?.signature||row.signature||row.expiredAttempts?.at(-1)?.signature||null,
    originalRetained:Boolean(original?.signedTransaction),replacementAllowed:false,reconciliationOnly:true};
}

// Internal worker primitive; never expose prepare/prove callbacks to HTTP input.
// The signed bytes and signature are committed before broadcast. An ambiguous
// outcome can only reconcile those same bytes. Expiry retains the full original
// archive and never grants a replacement signer for this immutable action key.
export async function executeAgencyJournal(options) {
  refuseSelectedLegacySigner();
  let {store:baseStore,connection,key,intent,authority,prepare,prove,
  now=()=>Date.now(),leaseMs=180000,reserveLamports=String(RESERVE),reconcileOnly=false,generation}=options;
  intent=structuredClone(intent);
  if(!/^agency:[1-9A-HJ-NP-Za-km-z]{32,44}:[012]:\d{1,10}$/.test(key)
    ||intent?.cluster!=='devnet'||!/^[a-f0-9]{64}$/.test(String(intent.approvedHash))
    ||typeof prepare!=='function'||typeof prove!=='function'||BigInt(reserveLamports)<RESERVE)
    throw new Error('A bounded, approved Devnet agency execution is required.');
  const genesis=await connection.getGenesisHash();refuseSelectedLegacySigner();
  if(genesis!==DEVNET_GENESIS_HASH)throw new Error('Agency execution requires Devnet.');
  const qaSourceAdmission=getQaSourceAdmission(),store=qaSourceStore(baseStore,qaSourceAdmission,intent.mint);
  const intentHash=allocationAuditHash(intent),token=randomUUID(),at=now();
  const boundary=(phase,extra={})=>requireGenerationFinancialBoundary({generation,store:baseStore,mint:intent.mint,operation:'agency',intentId:key,intentHash,phase,...extra});
  const initial=await store.read(),prior=initial[BUCKET]?.[key];
  const retired=retiredAgencyOriginal(prior,intentHash,key);if(retired)return retired;
  if(prior?.signingStartedAt!==undefined&&!prior.signature){if(prior.intentHash!==intentHash)throw Error('The immutable agency execution intent changed.');return{status:'verification-pending',key};}
  if(!prior?.signature&&!reconcileOnly)await boundary('acquire');
  const acquire=state=>{
    state[BUCKET]||={};const existing=state[BUCKET][key];
    if(existing&&(existing.intentHash!==intentHash||allocationAuditHash(existing.intent)!==intentHash))
      throw new Error('The immutable agency execution intent changed.');
    if(reconcileOnly&&!existing?.signature)throw new Error('Reconciliation requires an existing signed agency attempt.');
    if(existing?.signature||existing?.signingStartedAt!==undefined||agencyPreparationWait(existing,at))return{owned:false,row:snapshot(existing)};
    if(qaSourceAdmission&&intent.mint===qaSourceAdmission.mint)qaSourceAdmission.admit(state,{req:{headers:{}},mint:intent.mint,kind:'agency'});
    const row={...existing,key,intent:snapshot(intent),intentHash,status:'preparing',token,leaseUntil:at+leaseMs,
      createdAt:existing?.createdAt||new Date(at).toISOString()};
    state[BUCKET][key]=row;return{owned:true,row:snapshot(row)};
  };
  const acquired=prior?.signature||reconcileOnly?acquire(initial):await store.update(acquire);
  let row=acquired.row;
  if(row.evidence!==undefined&&allocationAuditHash(row.evidence)!==row.evidenceHash)
    throw new Error('Saved agency execution evidence changed.');
  const reconcile=async current=>{
    // Even a previous success is independently reproved on every caller pass.
    const proof=await prove(snapshot(current));
    if(!proof)return null;
    if(proof.signature!==current.signature||proof.finalized!==true||proof.balanceDeltaVerified!==true)
      throw new Error('Agency execution lacks finalized balance-change proof.');
    return store.update(state=>{
      const active=state[BUCKET]?.[key];
      if(active?.signature!==current.signature||active.intentHash!==intentHash)return null;
      const rest=active;
      const verifiedAt=new Date(now()).toISOString();
      state[BUCKET][key]={...rest,status:'finalized',proof:snapshot(proof),
        finalizedAt:active.finalizedAt||verifiedAt,lastVerifiedAt:verifiedAt};
      return{status:'finalized',signature:current.signature,key,proof:snapshot(proof)};
    });
  };
  if(row.signature){
    const verified=await reconcile(row);if(verified)return verified;
    if(reconcileOnly)return {...pending(row),reason:'A prior-program attempt requires finalized proof; no new submission is authorized.'};
    const outcome=(await connection.getSignatureStatuses([row.signature],{searchTransactionHistory:true})).value?.[0];
    if(outcome?.confirmationStatus==='finalized'&&outcome.err){
      await store.update(state=>{const active=state[BUCKET]?.[key];if(active?.signature===row.signature){
        active.status='failed-finalized';active.failedAt=new Date(now()).toISOString();}});
      return{status:'failed-finalized',signature:row.signature,key};
    }
    if(outcome?.confirmationStatus==='finalized'||!row.signedTransaction)return pending(row);
    await boundary('acquire');
    if(!(await connection.isBlockhashValid(row.blockhash,{commitment:'finalized'})).value){
      if(outcome)return pending(row);
      const expiry=await expiredAgencyAttempt(connection,row);if(!expiry)return pending(row);
      const retired=await store.update(state=>{
        const active=state[BUCKET]?.[key];
        if(active?.signature!==row.signature||active.intentHash!==intentHash)return false;
        const original=snapshot(active);delete original.expiredAttempts;
        const originalHash=allocationAuditHash(original),expiredAt=new Date(now()).toISOString();
        const {signature,signedTransaction,blockhash,lastValidBlockHeight,evidence,evidenceHash,preparedAt,...rest}=active;
        state[BUCKET][key]={...rest,status:'expired-unlanded',leaseUntil:0,nextAttemptAt:0,retiredOriginal:original,retiredOriginalHash:originalHash,
          expiredAttempts:[...(active.expiredAttempts||[]),{signature,blockhash,lastValidBlockHeight,...expiry,expiredAt,original,originalHash}]};
        return true;
      });
      return retired?retiredAgencyOriginal((await store.read())[BUCKET]?.[key],intentHash,key):pending(row);
    }
  }else{
    if(!acquired.owned)return agencyPreparationWait(row,at);
    try{
      const built=await prepare(snapshot(row));
      if(!(built?.transaction instanceof VersionedTransaction)||!Number.isSafeInteger(built.lastValidBlockHeight)
        ||built.lastValidBlockHeight<1||!/^(0|[1-9]\d*)$/.test(String(built.estimatedRentLamports)))
        throw new Error('An exact bounded agency transaction and rent estimate are required.');
      const tx=built.transaction,signer=new PublicKey(authority.publicKey);
      if(tx.message.header.numRequiredSignatures!==(built.priceSigner?2:1)||!tx.message.staticAccountKeys[0].equals(signer)
        ||(built.priceSigner&&!tx.message.staticAccountKeys[1].equals(built.priceSigner))
        ||tx.serialize().length>1232)throw new Error('The agency authority and approved transaction signers are required.');
      const[fee,balance,valid]=await Promise.all([connection.getFeeForMessage(tx.message,'confirmed'),
        connection.getBalance(signer,'finalized'),connection.isBlockhashValid(tx.message.recentBlockhash,'finalized')]);
      if(!valid.value||!Number.isSafeInteger(fee.value)||fee.value<0||!Number.isSafeInteger(balance)
        ||BigInt(balance)-BigInt(fee.value)-BigInt(built.estimatedRentLamports)<BigInt(reserveLamports))
        throw new Error('Agency execution would breach the protected payer reserve or its quote expired.');
      // Reserve and size checks precede price signing. Renew only our own lease
      // so a slow preparation cannot consume signing budget after losing ownership.
      const owned=await store.update(state=>{
        const active=state[BUCKET]?.[key];
        if(active?.signature||active?.token!==token||active.intentHash!==intentHash||active.leaseUntil<now())return false;
        active.leaseUntil=now()+leaseMs;Object.assign(active,{status:'signing',signingStartedAt:now(),unsignedMessageBase64:Buffer.from(tx.message.serialize()).toString('base64'),blockhash:tx.message.recentBlockhash,lastValidBlockHeight:built.lastValidBlockHeight});return true;
      });
      if(!owned)throw Object.assign(new Error('Agency preparation lease expired.'),{code:'AGENCY_PREPARATION_EXPIRED'});
      await boundary('sign',{messageHash:generationBoundaryHash(tx.message.serialize())});
      if(built.authorize)await built.authorize(tx);
      await boundary('sign',{messageHash:generationBoundaryHash(tx.message.serialize())});
      refuseSelectedLegacySigner();
      await signTransaction(tx,[authority]);
      const signedTransaction=Buffer.from(tx.serialize()).toString('base64'),signature=bs58.encode(tx.signatures[0]);
      const saved=await store.update(state=>{
        const active=state[BUCKET]?.[key];
        if(active?.signature||active?.token!==token||active?.intentHash!==intentHash)return null;
        return state[BUCKET][key]={...active,status:'verification-pending',signature,signedTransaction,
          ...(built.evidence===undefined?{}:{evidence:snapshot(built.evidence),evidenceHash:allocationAuditHash(built.evidence)}),
          blockhash:tx.message.recentBlockhash,lastValidBlockHeight:built.lastValidBlockHeight,
          preparedAt:new Date(now()).toISOString()};
      });
      if(!saved)throw Object.assign(new Error('Agency preparation lease expired.'),{code:'AGENCY_PREPARATION_EXPIRED'});
      row=snapshot(saved);
    }catch(error){
      const retained=(await store.read())[BUCKET]?.[key];
      if(retained?.signingStartedAt===undefined)await recordAgencyPreparationFailure({store,key,token,error,now:now()});
      throw error;
    }
  }
  // Saved signed bytes are immutable. Neither a timeout nor a process restart
  // alone authorizes a fresh signature, quote, X post, or debit for this action key.
  await boundary('send',generationBoundaryWirePins(generation,row.signedTransaction));
  refuseSelectedLegacySigner();
  try{
    const sent=await connection.sendRawTransaction(Buffer.from(row.signedTransaction,'base64'),
      {skipPreflight:false,preflightCommitment:'confirmed',maxRetries:0});
    if(sent!==row.signature)throw new Error('RPC returned a different agency signature.');
  }catch{
    // Even explicit RPC errors are reconciled, never assumed to mean no debit.
  }
  return await reconcile(row)||pending(row);
}
