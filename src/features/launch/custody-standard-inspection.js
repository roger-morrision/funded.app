import {VersionedTransaction} from '@solana/web3.js';
import {Buffer} from 'buffer';

const requireValue=(value,message)=>{if(!value)throw Error(message);};
const hex=value=>typeof value==='string'&&/^[a-f0-9]{64}$/.test(value);
const canonical=value=>JSON.stringify(value===null||typeof value!=='object'?value:Array.isArray(value)?value.map(v=>JSON.parse(canonical(v))):Object.fromEntries(Object.keys(value).sort().map(k=>[k,JSON.parse(canonical(value[k]))])));
const hash=async bytes=>Array.from(new Uint8Array(await crypto.subtle.digest('SHA-256',bytes)),b=>b.toString(16).padStart(2,'0')).join('');

// Recover public identifiers from the actual creator-owned private mint alias.
// This never creates a quote, key, wallet signature, source or transport grant.
export async function inspectCustodyStandardOriginal({client,state,row,session}){
 const result=await client.call('inspect',{mint:row.mint});state.assert();
 requireValue(result.mint===row.mint&&result.originalOnly===true&&result.financialAdmission===false,'Private launch inspection does not match this original.');
 if(result.status==='metadata-unavailable')throw Error('Original metadata is not available yet. Retry recovery after its request finishes; no coin transaction will be sent.');
 requireValue(result.creator===session.address&&typeof result.metadataPreparationId==='string'&&/^[a-f0-9-]{36}$/i.test(result.metadataPreparationId)
  &&(!row.metadataPreparationId||row.metadataPreparationId===result.metadataPreparationId),'Private launch metadata ownership changed.');
 if(result.status==='cancelled-unprepared')return {cancelledUnprepared:true,mint:row.mint};
 if(result.status==='unprepared'){
  requireValue(!result.signature&&!result.preparationId,'A retained original cannot be cancelled as unprepared.');
  const cancelled=await client.call('cancel-unprepared',{mint:row.mint});state.assert();
  requireValue(cancelled.mint===row.mint&&cancelled.creator===session.address&&cancelled.metadataPreparationId===result.metadataPreparationId
   &&cancelled.status==='cancelled-unprepared'&&cancelled.originalOnly===true&&cancelled.financialAdmission===false,'The absent private launch could not be cancelled.');
  return {cancelledUnprepared:true,mint:row.mint};
 }
 requireValue(hex(result.preparationId)&&hex(result.messageHash)&&Number.isSafeInteger(result.lastValidBlockHeight)&&result.lastValidBlockHeight>0
  &&['prepared','expired-unsigned','wallet-archived','submitted','uncertain','finalized','failed'].includes(result.status)
  &&typeof result.transactionBase64==='string'&&result.transactionBase64.length<=1644,'The retained private preparation is incomplete.');
 const transaction=VersionedTransaction.deserialize(Buffer.from(result.transactionBase64,'base64'));
 requireValue(Buffer.from(transaction.serialize()).toString('base64')===result.transactionBase64
  &&transaction.signatures.every(signature=>signature.every(byte=>byte===0))&&transaction.message.header.numRequiredSignatures===2
  &&String(transaction.message.staticAccountKeys[0])===session.address&&String(transaction.message.staticAccountKeys[1])===row.mint
  &&await hash(transaction.message.serialize())===result.messageHash,'The inspected original message or wallet signers changed.');
 const registration=result.registration;
 requireValue(registration?.chain==='solana'&&registration.cluster==='devnet'&&registration.mint===row.mint
  &&registration.creatorWallet===session.address&&registration.launchServiceFee?.quoteId===result.serviceQuoteId
  &&(!row.messageHash||row.messageHash===result.messageHash)&&(!row.registration||canonical(row.registration)===canonical(registration)),
  'The inspected original registration changed.');
 const request={mint:row.mint,preparationId:result.metadataPreparationId,serviceQuoteId:result.serviceQuoteId,transactionBase64:result.transactionBase64,
  registration,lastValidBlockHeight:result.lastValidBlockHeight};
 if(row.retry)requireValue(canonical(row.retry.request)===canonical(request),'The inspected original differs from the retained unsigned review.');
 const recovered={...row,metadataPreparationId:result.metadataPreparationId,preparationId:result.preparationId,messageHash:result.messageHash,registration,
  lastValidBlockHeight:result.lastValidBlockHeight,status:result.signature?result.status==='wallet-archived'?'prepared':result.status:'prepared',
  ...(result.signature?{signature:result.signature}:{})};
 state.save(recovered);return {row:recovered};
}
