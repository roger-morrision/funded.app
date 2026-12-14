import {refuseSelectedLegacySigner} from './custody-legacy-signer-boundary.mjs';
import {randomUUID} from 'node:crypto';
import bs58 from 'bs58';
import {VersionedTransaction} from '@solana/web3.js';
import {allocationAuditHash} from './allocation-audit-hash.mjs';
import { signTransaction } from './transaction-signing.mjs';
import { trackProcessOperation } from './process-lifecycle.mjs';
import {requireGenerationFinancialBoundary,generationBoundaryHash,generationBoundaryWirePins} from './devnet-generation-financial-boundary.mjs';

const BUCKET='developerTokenReleases';
const clone=value=>structuredClone(value);
const MAX_FEE=100000,MAX_RENT=10000000,RESERVE=3000000000,DAILY_BUDGET=20000000;
const terminal=row=>['finalized','failed'].includes(row.status);
function dailySpend(rows,at){
  let spent=0;
  for(const row of Object.values(rows).flatMap(value=>[value,...(value.attempts||[])])){
    const amount=row.reservedLamports??0;
    if(!Number.isSafeInteger(amount)||amount<0)throw Error('Saved developer release budget is invalid.');
    const times=[row.preparedAt,row.lastTransportAt,row.finalizedAt,row.failedAt].filter(Number.isSafeInteger);
    // Uncertain liabilities never expire merely because their signer is slow.
    if(!terminal(row)||!times.length||Math.max(...times)>=at-86400000)spent+=amount;
    if(!Number.isSafeInteger(spent))throw Error('Saved developer release budget is invalid.');
  }
  return spent;
}
const nativeSlot=row=>{
  const slot=row.status==='finalized'&&row.proof?.status==='finalized'&&row.proof.signature===row.signature?row.proof.slot:row.status==='failed'?row.failedSlot:null;
  return Number.isSafeInteger(slot)&&slot>0?slot:null;
};
function payerRows(rows,payer){
  return Object.values(rows).flatMap(parent=>[parent,...(parent.attempts||[])].filter(row=>{
    const owner=row.intent?.payer||parent.intent?.payer;return !owner||owner===payer;
  }));
}
function payerFinalitySlot(rows,payer){return Math.max(0,...payerRows(rows,payer).map(row=>nativeSlot(row)||0));}
function requireBalanceContext(rows,payer,balance){
  const slot=balance?.context?.slot;
  if(!Number.isSafeInteger(slot)||slot<=0||!Number.isSafeInteger(balance?.value)||balance.value<0
    ||slot<payerFinalitySlot(rows,payer))throw Error('Developer release payer balance context unavailable.');
  return balance.value;
}
function pendingPayerSpend(rows,payer,contextSlot){
  let spent=0;
  for(const row of payerRows(rows,payer)){
    const slot=nativeSlot(row);
    if(!terminal(row)||!slot||slot>contextSlot)spent+=row.reservedLamports??0;
  }
  return spent;
}
// Journal before sending. Unknown outcomes only rebroadcast the same bytes.
export async function executeDeveloperRelease(options) {
  refuseSelectedLegacySigner();
  let {store,connection,authority,intent,prepare,prove,now=Date.now,generation}=options;
  intent=structuredClone(intent);
  if(intent.cluster!=='devnet')throw Error('Approved Devnet release required.');
  const genesis=await connection.getGenesisHash();refuseSelectedLegacySigner();
  if(genesis!=='EtWTRABZaYq6iMfeYKouRu166VU2xqa1wcaWoxPkrZBG'
    ||!/^[a-f0-9]{64}$/.test(intent.approvedHash)||intent.payer!==authority.publicKey.toBase58())throw Error('Approved Devnet release required.');
  const key=`${intent.programId}:${intent.mint}`,hash=allocationAuditHash(intent),token=randomUUID(),at=now();
  const boundary=(phase,extra={})=>requireGenerationFinancialBoundary({generation,store,mint:intent.mint,operation:'developer-release',intentId:key,intentHash:hash,phase,...extra});
  const prior=typeof store.read==='function'?(await store.read())[BUCKET]?.[key]:null;if(prior&&prior.intentHash!==hash)throw Error('Developer release intent changed.');
  const originalOnly=prior&&(prior.signature||prior.status==='signing'||prior.attempts?.length||['expired','failed','finalized'].includes(prior.status));
  if(!originalOnly)await boundary('acquire');
  const row=originalOnly?clone(prior):await store.update(state=>{
    const rows=state[BUCKET]||={};const old=rows[key];
    if(old&&old.intentHash!==hash)throw Error('Developer release intent changed.');
    if(old?.signature||old?.status==='signing'||old?.attempts?.length||['expired','failed','finalized'].includes(old?.status)||old?.leaseUntil>at)return clone(old);
    return clone(rows[key]={...old,intent:clone(intent),intentHash:hash,status:'preparing',token,leaseUntil:at+60000,attempts:old?.attempts||[]});
  });
  async function readPayerBalance(){
    const minContextSlot=await store.update(state=>payerFinalitySlot(state[BUCKET]||{},intent.payer));
    const balance=await connection.getBalanceAndContext(authority.publicKey,{commitment:'finalized',...(minContextSlot?{minContextSlot}:{})});
    requireBalanceContext({},intent.payer,balance);
    if(balance.context.slot<minContextSlot)throw Error('Developer release payer balance context unavailable.');
    return balance;
  }
  async function reconcile(current){
    const proof=await prove(current);
    if(proof?.status!=='finalized')return null;
    if(proof.signature!==current.signature||proof.amount!==intent.amount||!Number.isSafeInteger(proof.slot)||proof.slot<=0)throw Error('Developer release proof differs.');
    return store.update(state=>{
      const active=state[BUCKET][key];if(active.signature!==current.signature)return null;
      state[BUCKET][key]={...active,status:'finalized',proof:clone(proof),finalizedAt:now()};
      return {status:'finalized',signature:current.signature,amount:proof.amount};
    });
  }
  let active=row;
  if(row.signature){
    const result=await reconcile(row);if(result)return result;
    if(row.status==='failed')return {status:'failed',signature:row.signature};
    if(row.status==='finalized')return {status:'pending',signature:row.signature};
    const status=(await connection.getSignatureStatuses([row.signature],{searchTransactionHistory:true})).value?.[0];
    const expired=status===null&&await connection.getBlockHeight('finalized')>row.lastValidBlockHeight;
    if(status?.confirmationStatus==='finalized'&&status.err){
      await store.update(state=>{const current=state[BUCKET][key];if(current.signature!==row.signature)return;
        state[BUCKET][key]={...current,status:'failed',failedAt:now(),...(Number.isSafeInteger(status.slot)&&status.slot>0?{failedSlot:status.slot}:{})};
      });
      return {status:'failed',signature:row.signature};
    }
    // Expiry/null status is not non-payment evidence or replacement authority.
    if(expired||status?.confirmationStatus==='finalized'||!row.signedTransaction)return {status:'pending',signature:row.signature};
  }else{
    // Historical cleanup may already have removed an original. Preserve its
    // remaining evidence; an uncertain signer must never acquire a new lease.
    if(row.status==='signing'||row.attempts?.length||['expired','failed','finalized'].includes(row.status))return {status:'pending'};
    if(row.token!==token)return {status:'busy'};
    if(row.attempts.length>=10)throw Error('Developer release retry limit reached.');
    const built=await prepare();const tx=built.transaction;
    if(!(tx instanceof VersionedTransaction)||tx.message.header.numRequiredSignatures!==1
      ||!tx.message.staticAccountKeys[0].equals(authority.publicKey)||tx.serialize().length>1232
      ||!Number.isSafeInteger(built.lastValidBlockHeight)||!Number.isSafeInteger(built.rentLamports)
      ||built.rentLamports<0||built.rentLamports>MAX_RENT)throw Error('Unbounded developer release transaction.');
    const [fee,balance,valid]=await Promise.all([
      trackProcessOperation('developer-release-fee',()=>connection.getFeeForMessage(tx.message,'confirmed')),
      trackProcessOperation('developer-release-balance',readPayerBalance),
      trackProcessOperation('developer-release-blockhash',()=>connection.isBlockhashValid(tx.message.recentBlockhash,'finalized')),
    ]);
    if(!valid.value||!Number.isSafeInteger(fee.value)||fee.value<0||fee.value>MAX_FEE
      ||balance.value-fee.value-built.rentLamports<=RESERVE)throw Error('Developer release payer budget unavailable.');
    const admitted=await store.update(state=>{
      const current=state[BUCKET][key];
      if(current.token!==token||current.status!=='preparing'||current.signature||current.leaseUntil<now())return false;
      const spent=dailySpend(state[BUCKET],now());
      const available=requireBalanceContext(state[BUCKET],intent.payer,balance);
      const reservedLamports=fee.value+built.rentLamports;
      if(spent+reservedLamports>DAILY_BUDGET)throw Error('Daily developer release budget exhausted.');
      if(available-pendingPayerSpend(state[BUCKET],intent.payer,balance.context.slot)-reservedLamports<=RESERVE)throw Error('Developer release payer budget unavailable.');
      state[BUCKET][key]={...current,status:'signing',signingStartedAt:now(),
        unsignedMessageBase64:Buffer.from(tx.message.serialize()).toString('base64'),blockhash:tx.message.recentBlockhash,lastValidBlockHeight:built.lastValidBlockHeight,
        reservedLamports,preparedAt:now()};
      return clone(state[BUCKET][key]);
    });
    if(!admitted)return {status:'superseded'};
    await boundary('sign',{messageHash:generationBoundaryHash(tx.message.serialize())});
    refuseSelectedLegacySigner();
    await signTransaction(tx,[authority]);
    active={...admitted,status:'pending',signature:bs58.encode(tx.signatures[0]),signedTransaction:Buffer.from(tx.serialize()).toString('base64')};
    const saved=await store.update(state=>{
      const current=state[BUCKET][key];if(current.token!==token||current.status!=='signing'||current.signature)return false;
      // Archive a late signer result even after its preparation lease expired.
      state[BUCKET][key]=clone({...current,...active});return true;
    });
    if(!saved)return {status:'superseded'};
  }
  if(!(await connection.isBlockhashValid(active.blockhash,'finalized')).value
    ||await connection.getBlockHeight('finalized')>active.lastValidBlockHeight)return {status:'pending',signature:active.signature};
  await boundary('acquire');
  const balance=await trackProcessOperation('developer-release-transport-balance',readPayerBalance);
  if(!Number.isSafeInteger(active.reservedLamports)||active.reservedLamports<0
    ||active.reservedLamports>MAX_FEE+MAX_RENT||balance.value-active.reservedLamports<=RESERVE)throw Error('Developer release payer budget unavailable.');
  const transport=await store.update(state=>{
    const current=state[BUCKET][key];
    if(current.signature!==active.signature||current.signedTransaction!==active.signedTransaction)throw Error('Saved developer release original changed.');
    if(terminal(current))return false;
    if(dailySpend(state[BUCKET],now())>DAILY_BUDGET)throw Error('Daily developer release budget exhausted.');
    const available=requireBalanceContext(state[BUCKET],intent.payer,balance);
    if(available-pendingPayerSpend(state[BUCKET],intent.payer,balance.context.slot)<=RESERVE)throw Error('Developer release payer budget unavailable.');
    current.lastTransportAt=now();return true;
  });
  if(!transport)return {status:'pending',signature:active.signature};
  await boundary('send',generationBoundaryWirePins(generation,active.signedTransaction));
  refuseSelectedLegacySigner();
  try{await connection.sendRawTransaction(Buffer.from(active.signedTransaction,'base64'),{skipPreflight:false,preflightCommitment:'confirmed',maxRetries:0});}catch{/* Reconcile receipt identity. */}
  return await reconcile(active)||{status:'pending',signature:active.signature};
}
