// Selected private producer. The immutable quote and finalized funding receipt
// determine each level. A public request supplies only its key and wallet approval.
import assert from 'node:assert/strict';
import {isDeepStrictEqual as same} from 'node:util';
import {Transaction} from '@solana/web3.js';
import {NATIVE_MINT} from '@solana/spl-token';
import {prepareWalletPaidClaim} from './wallet-paid-claim.mjs';
import {fundedTradeLevel,tradeClaimRequest,tradeLevelInstructions} from './custody-native-trade-referral.mjs';
import {requireDevnetGenerationAdmission} from './devnet-generation-admission.mjs';
import {requireDevnetGenerationCustodyResident} from './devnet-generation-custody.mjs';
import {createCustodyResidentExecution} from './custody-resident-execution.mjs';
import {createCustodyReservationJournal} from './custody-reservation-journal.mjs';
import {verifyCustodyNativeQuote,custodyHash,decodeCustodyWire} from './custody-native-costs.mjs';
import {custodyAliasKey} from './custody-identities.mjs';

const recoveryCursors=new WeakMap();
const maxListRecoveries=4;
function candidatesForList(resident,wallet,pending){
 let cursors=recoveryCursors.get(resident);
 if(!cursors){cursors=new Map();recoveryCursors.set(resident,cursors);}
 if(pending.length<=maxListRecoveries){cursors.delete(wallet);return pending;}
 pending.sort((a,b)=>a.row.reservationId.localeCompare(b.row.reservationId));
 const after=cursors.get(wallet),next=pending.findIndex(entry=>entry.row.reservationId>after);
 const start=next<0?0:next;
 const batch=pending.slice(start,start+maxListRecoveries);
 batch.push(...pending.slice(0,maxListRecoveries-batch.length));
 cursors.set(wallet,batch.at(-1).row.reservationId);
 return batch;
}
function publicLevel(quote,item){
 return {quoteId:quote.id,level:item.level,wallet:item.recipient,recipient:item.recipient,source:'app-trade-fee',asset:quote.quoteMint===String(NATIVE_MINT)?'SOL':quote.quoteMint,
  mint:quote.mint,trader:quote.trader,feeRaw:quote.feeRaw,amountRaw:item.amountRaw,...(quote.quoteMint===String(NATIVE_MINT)?{amountLamports:item.amountRaw}:{}),quoteMint:quote.quoteMint,quoteDecimals:quote.quoteDecimals};
}
function status(row,terms){
 const signature=row.original?.signature||row.walletContributions[0].signature;
 if(row.terminal?.outcome==='succeeded'){
  const evidence=row.terminal.nativeEvidence;
  assert(evidence.kind==='trade-referral-claim-v1'&&evidence.balanceDeltaVerified&&evidence.amountRaw===terms.amountRaw&&evidence.recipient===terms.wallet
   &&evidence.quoteMint===terms.quoteMint&&evidence.quoteDecimals===terms.quoteDecimals&&evidence.level===terms.level&&row.terminal.signature===signature);
  return {...terms,status:'finalized',signature,payoutSignature:signature,balanceDeltaVerified:true,finalized:true};
 }
 return {...terms,status:row.terminal?'failed':'verification-pending',signature,payoutSignature:signature,finalized:false};
}
function canResume(row){
 if(row.terminal||row.transport)return false;
 // A signer invocation without its archived result has an uncertain outcome.
 return (row.signerInvocations||[]).every(invocation=>row.contributions?.some(s=>s.publicKey===invocation.publicKey));
}
async function liveApproval(connection,row,wallet){
 const wire=decodeCustodyWire(row.request.transactionBase64);
 assert(wire.messageHash===row.messageHash&&wire.message.toString('base64')===row.messageBase64
  &&same(wire.signatures,row.walletContributions)&&wire.signatures.length===1&&wire.signatures[0].publicKey===wallet
  &&same(wire.requiredSigners,[wallet,row.quote.nativeSource.tradeReferral.vault]));
 const minContextSlot=row.quote.balance.slot;
 try{
  const valid=await connection.isBlockhashValid(wire.transaction.message.recentBlockhash,{commitment:'finalized',minContextSlot});
  return valid?.value===true&&Number.isSafeInteger(valid.context?.slot)&&valid.context.slot>=minContextSlot;
 }catch{return false;}
}
export async function privateTradeClaim({custodyResident,wallet,action,input}){
 const {generation,store,policy}=requireDevnetGenerationCustodyResident(custodyResident),{connection}=requireDevnetGenerationAdmission(generation).context;
 const g=policy.generation,{generationId,generationIdentityDigest}=generation.publicDescriptor();
 const journal=createCustodyReservationJournal({store,generation});let execution;
 const read=async(quoteId,level)=>{
  const aliasKey=custodyAliasKey({generationId,generationIdentityDigest,family:'reward',phase:'trade-referral',intentId:'app-trade-referral:'+quoteId+':'+level});
  return journal.readOriginal({genesisHash:g.genesisHash,authority:g.deployment.authority,aliasKey,reservationId:aliasKey});
 };
 try{
  await custodyResident.assertCurrent();
  if(action==='claims'){
   const state=await store.read(),claims=[],pending=[];
   for(const [id,receipt]of Object.entries(state.appTradeReferralReceipts||{})){
    const quote=receipt.quote,source=state.devnetGenerationSources?.['app-trade-fee:'+id];
    if(!quote||!receipt.finalized||!receipt.balanceDeltaVerified||!source||source.native.signature!==receipt.signature
     ||source.binding.generationIdentityDigest!==generationIdentityDigest||!same(quote,state.appTradeReferralQuotes[id]))continue;
    for(const item of quote.levels)if(item.recipient===wallet&&BigInt(item.amountRaw)>0n){
     const terms=publicLevel(quote,item),row=await read(id,item.level);
     if(!row){claims.push({...terms,status:'claimable'});continue;}
     const projected=status(row,terms);
     if(!row.terminal&&(row.transport&&row.original||canResume(row))){
      const facts=row.quote.nativeSource.tradeReferral;
      assert(facts.quoteId===id&&facts.level===item.level&&facts.wallet===wallet&&facts.signature===source.native.signature
       &&facts.sourceHash===source.sourceHash&&facts.amountRaw===item.amountRaw&&facts.quoteMint===quote.quoteMint&&facts.quoteDecimals===quote.quoteDecimals
       &&same(row.request,tradeClaimRequest(generation,facts,row.request.transactionBase64))&&row.requestHash===custodyHash(row.request));
      pending.push({row,terms,index:claims.length});
     }
     claims.push({...projected,status:projected.finalized?'paid':projected.status});
    }
   }
   for(const {row,terms,index} of candidatesForList(custodyResident,wallet,pending)){
    if(!row.transport){
     if(await liveApproval(connection,row,wallet)){
      const latest=await read(terms.quoteId,terms.level);
      assert(latest.reservationId===row.reservationId&&latest.requestHash===row.requestHash&&latest.messageHash===row.messageHash);
      const projected=status(latest,terms);
      claims[index]={...projected,status:canResume(latest)?'resume-ready':projected.finalized?'paid':projected.status};
     }
     continue;
    }
    execution??=await createCustodyResidentExecution({resident:custodyResident});
    try{await execution.recover({schemaVersion:1,reservationId:row.reservationId});}
    catch{await custodyResident.assertCurrent();} // Another reader may have published the original first.
    const latest=await read(terms.quoteId,terms.level);
    assert(latest.reservationId===row.reservationId&&latest.original.signature===row.original.signature&&latest.requestHash===row.requestHash);
    const projected=status(latest,terms);
    claims[index]={...projected,status:projected.finalized?'paid':projected.status};
   }
   return {wallet,claims};
  }
  const {quoteId,level,walletSignedTransaction,resumeSignature}=input;
  const funded=await fundedTradeLevel({generation,store,quoteId,level,wallet}),{facts,quote}=funded;
  const terms=publicLevel(quote,quote.levels.find(item=>item.level===level));
  let row=await read(quoteId,level),created=false;
  if(resumeSignature)assert(row?.walletContributions?.length===1&&row.walletContributions[0].publicKey===wallet
   &&row.walletContributions[0].signature===resumeSignature,'The saved recipient approval differs.');
  if(!row&&!walletSignedTransaction){
   const instructions=await tradeLevelInstructions(connection,funded);
   const block=await connection.getLatestBlockhashAndContext({commitment:'finalized',minContextSlot:facts.slot});
   assert(block.context.slot>=facts.slot&&Number.isSafeInteger(block.value.lastValidBlockHeight));
   const transaction=prepareWalletPaidClaim({instructions,wallet,blockhash:block.value.blockhash});
   return {...terms,status:'awaiting-wallet-signature',cluster:'devnet',lastValidBlockHeight:block.value.lastValidBlockHeight,transaction,
    custodyPreparationId:custodyHash({generationIdentityDigest,wallet,quoteId,level}),custodyMessageHash:custodyHash(Transaction.from(Buffer.from(transaction,'base64')).serializeMessage())};
  }
  if(!row){
   const request=tradeClaimRequest(generation,facts,walletSignedTransaction);
   const verified=await verifyCustodyNativeQuote({generation,store,request});
   assert(verified,'The exact wallet approval and funded trade level are required.');
   const reservation=await journal.reserve({request,quote:verified});
   row=reservation.row;created=Boolean(reservation.reservation);
  }
  assert(same(row.request,tradeClaimRequest(generation,facts,row.request.transactionBase64))&&same(row.quote.nativeSource.tradeReferral,facts)
   &&row.requestHash===custodyHash(row.request)&&(!walletSignedTransaction||walletSignedTransaction===row.request.transactionBase64));
  if(!row.terminal){
   if(!row.transport&&!created&&(!resumeSignature||!canResume(row)||!await liveApproval(connection,row,wallet)))return status(row,terms);
   execution=await createCustodyResidentExecution({resident:custodyResident});
   const scope={schemaVersion:1,reservationId:row.reservationId};
   try{if(row.transport)await execution.recover(scope);else await execution.execute(scope);}
   catch(error){
    if(!resumeSignature)throw error;
    await custodyResident.assertCurrent();
   }
   const latest=await read(quoteId,level);
   assert(latest.reservationId===row.reservationId&&latest.requestHash===row.requestHash&&latest.messageHash===row.messageHash);
   row=latest;
  }
  return status(row,terms);
 }finally{
  journal.stop();execution?.stop();await Promise.all([journal.drain(),execution?.drain()]);
 }
}
