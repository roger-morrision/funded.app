import assert from 'node:assert/strict';
import {createHash} from 'node:crypto';
import {PublicKey,VersionedTransaction} from '@solana/web3.js';
import nacl from 'tweetnacl';import bs58 from 'bs58';
import {PROGRAM_ID,PROGRAM_DATA_SHA256} from './config.mjs';
import {v3BuybackSourceSpent,v3BuybackNextOrder} from '../../server/v3-buyback-orders.mjs';
import {v3BuybackId} from '../../server/v3-buyback-instruction.mjs';
export const buybackHash=value=>createHash('sha256').update(typeof value==='string'||Buffer.isBuffer(value)?value:JSON.stringify(value)).digest('hex');
const address=value=>new PublicKey(value).toBase58(),positive=value=>/^[1-9]\d*$/.test(String(value));
export const BUYBACK_QA_MINTS=Object.freeze(['Cpo1Zn6t6nWJY6ruGhVwUqAS3Q4yXybBftv2VgBvnzv6','BkLnJSsxPGhmbuXhKwtqhQ1C9Chwcp3Abe6hanRgWjuB']);
export function messageTemplateHash(message){
 return buybackHash({version:message.version,header:message.header,keys:message.staticAccountKeys.map(String),
  instructions:message.compiledInstructions.map(ix=>({program:ix.programIdIndex,keys:Array.from(ix.accountKeyIndexes),data:Buffer.from(ix.data).toString('hex')})),
  lookups:message.addressTableLookups.map(row=>({key:String(row.accountKey),writable:Array.from(row.writableIndexes),readonly:Array.from(row.readonlyIndexes)}))});
}
export function requireBuybackProbe(spec){
 assert(spec?.version===1&&spec.cluster==='devnet'&&spec.programId===PROGRAM_ID&&spec.programDataSha256===PROGRAM_DATA_SHA256,'Pinned Devnet buyback probe required.');
 for(const name of ['mint','authority','priceSigner'])assert.equal(address(spec[name]),spec[name]);
 assert(spec.authority!==spec.priceSigner&&BUYBACK_QA_MINTS.includes(spec.mint)&&spec.qaProvenance?.accepted===true
  &&spec.qaProvenance.mint===spec.mint&&/^[a-f0-9]{64}$/.test(spec.qaProvenance.artifactSha256||''),'Explicit QA provenance required; public coins are excluded.');
 for(const name of ['source','settlementSignature'])assert(/^[1-9A-HJ-NP-Za-km-z]{64,88}$/.test(spec[name]||''));
 assert(Number.isSafeInteger(spec.round)&&spec.round>0&&spec.orderKey===(spec.round===1?spec.source:`${spec.source}:${spec.round}`));
 assert(spec.buybackId===v3BuybackId([spec.source],spec.round).toString('hex')&&['curve','amm'].includes(spec.venue)
  &&/^[a-f0-9]{64}$/.test(spec.messageTemplateHash||''));
 assert(positive(spec.maximumAuthorityDebitLamports)&&BigInt(spec.maximumAuthorityDebitLamports)<=5000000n
  &&positive(spec.maximumVaultDebitLamports)&&BigInt(spec.maximumVaultDebitLamports)>=10000n&&BigInt(spec.maximumVaultDebitLamports)<=100000n
  &&spec.minimumAuthorityLamports==='3000000000','Buyback caps exceed the isolated acceptance bounds.');
 assert(positive(spec.quote?.maxTotalDebit)&&BigInt(spec.quote.maxTotalDebit)<=BigInt(spec.maximumVaultDebitLamports)&&positive(spec.quote.minBaseAmountOut));
 const prepared=Date.parse(spec.preparedAt),deadline=Date.parse(spec.deadlineAt);
 assert(Number.isFinite(prepared)&&Number.isFinite(deadline)&&deadline>prepared&&deadline-prepared<=300000,'Explicit bounded QA watchdog deadline required.');
 assert(typeof spec.unsignedTransactionBase64==='string'&&spec.unsignedTransactionBase64.length<=1644);
 const raw=Buffer.from(spec.unsignedTransactionBase64,'base64');assert(raw.length<=1232&&raw.toString('base64')===spec.unsignedTransactionBase64);
 const template=VersionedTransaction.deserialize(raw);assert(template.signatures.every(bytes=>bytes.every(byte=>byte===0))
  &&template.message.header.numRequiredSignatures===2&&String(template.message.staticAccountKeys[0])===spec.authority
  &&String(template.message.staticAccountKeys[1])===spec.priceSigner&&messageTemplateHash(template.message)===spec.messageTemplateHash);
 return spec;
}
export function buybackAttemptIdentity(row){
 return Object.fromEntries(['signature','signedTransaction','blockhash','lastValidBlockHeight','blockhashCommitment','blockhashContextSlot','blockhashObtainedAt','buybackId','programId','approvedHash','mint','collectionSignature','settlementSignature',
  'receiptAddress','baseTokenProgram','priceSigner','spendableQuoteIn','minBaseAmountOut','maxTotalDebit','pumpProgram','pumpData','pumpKeys','round','cycleId','sourceKind','sourceBudgets','curveCreatorVaultRentLamports'].map(name=>[name,row[name]]));
}
export function requireBuybackWire(row,spec){
 requireBuybackProbe(spec);assert(row?.mint===spec.mint&&row.collectionSignature===spec.source&&row.settlementSignature===spec.settlementSignature
  &&row.programId===spec.programId&&row.approvedHash===spec.programDataSha256&&row.buybackId===spec.buybackId
  &&Number(row.round)===spec.round&&row.priceSigner===spec.priceSigner&&row.maxTotalDebit===spec.quote.maxTotalDebit&&row.minBaseAmountOut===spec.quote.minBaseAmountOut);
 assert(typeof row.signedTransaction==='string'&&row.signedTransaction.length<=1644);
 const wire=Buffer.from(row.signedTransaction,'base64');assert(wire.length<=1232&&wire.toString('base64')===row.signedTransaction);
 const transaction=VersionedTransaction.deserialize(wire),message=transaction.message;
 assert(message.header.numRequiredSignatures===2&&String(message.staticAccountKeys[0])===spec.authority&&String(message.staticAccountKeys[1])===spec.priceSigner
  &&messageTemplateHash(message)===spec.messageTemplateHash&&message.recentBlockhash===row.blockhash
  &&Number.isSafeInteger(row.lastValidBlockHeight)&&row.lastValidBlockHeight>0&&bs58.encode(transaction.signatures[0])===row.signature);
 for(let index=0;index<2;index++)assert(nacl.sign.detached.verify(message.serialize(),transaction.signatures[index],message.staticAccountKeys[index].toBytes()),'Saved buyback signature differs from its original wire.');
 return{transaction,wire,messageHash:buybackHash(message.serialize()),wireHash:buybackHash(wire)};
}
export function guardBuybackJournal(store,spec,{original}={}){
 requireBuybackProbe(spec);
 const outside=state=>buybackHash({...state,v3BuybackOrders:Object.fromEntries(Object.entries(state.v3BuybackOrders||{}).filter(([key])=>key!==spec.orderKey))});
 return{read:()=>store.read(),update:change=>store.update(async state=>{
  const before=outside(state),previous=state.v3BuybackOrders?.[spec.orderKey],result=await change(state),current=state.v3BuybackOrders?.[spec.orderKey];
  assert.equal(outside(state),before,'Probe refused a write outside its single reviewed buyback order.');
  if(original||previous?.signature){const retained=original||previous;
   assert(current&&buybackHash(buybackAttemptIdentity(current))===buybackHash(buybackAttemptIdentity(retained)),'Original buyback wire must remain unchanged; reconcile without replacement.');}
  if(current?.signature)requireBuybackWire(current,spec);return result;
 })};
}
export function guardBuybackBroadcast({store,spec,broadcast}){
 return async wire=>{const state=await store.read(),row=state.v3BuybackOrders?.[spec.orderKey],saved=requireBuybackWire(row,spec);
  assert(saved.wire.equals(Buffer.from(wire)),'The actual journal must contain this exact wire before physical transport.');return broadcast(wire,row);};
}
// Evidence first: a fully signed SQL original must survive even when the
// unchanged production submitter refuses its next block-height/deadline check.
export function createBuybackSignedOriginalGate({store,spec,archive,submit}){
 assert(typeof archive==='function'&&typeof submit==='function');let started=false,acknowledged=false,savedWire=null;
 const requireArchived=(wire,row)=>{assert(acknowledged&&savedWire,'The exact signed original has no durable archive acknowledgement.');const saved=requireBuybackWire(row,spec);assert(saved.wire.equals(Buffer.from(wire))&&savedWire.equals(Buffer.from(wire)),'Transport differs from the acknowledged original.');};
 return{requireArchived,async submit(input){assert(!started,'Only one signed original may enter the archive gate.');started=true;
  const state=await store.read(),row=state.v3BuybackOrders?.[spec.orderKey],saved=requireBuybackWire(row,spec),wire=Buffer.from(input.transaction.serialize());assert(saved.wire.equals(wire),'Actual signed submission differs from its durable SQL original.');savedWire=Buffer.from(wire);
  await archive({wire:Buffer.from(wire),row:structuredClone(row)});acknowledged=true;assert(savedWire.equals(Buffer.from(input.transaction.serialize())),'Signed original changed during archival.');requireArchived(wire,row);return submit(input);
 }};
}
export function actualBuybackCrashEstablished(report,proof){
 const event=report.acceptedSendBoundary,observed=report.crash?.messages?.find(row=>row.type==='submitted-before-worker-confirmation');
 return Boolean(event&&observed&&report.crash.killedChild===true&&report.crash.signal==='SIGKILL'&&event.pid===report.crash.killedPid
  &&buybackHash(event)===buybackHash(observed)&&event.counters?.broadcastCalls===1&&event.counters?.confirmationCalls===0
  &&event.identity?.signature===proof?.signature&&event.wireHash===proof?.wireHash&&event.messageHash===proof?.messageHash);
}
export function eligibleQaBuybackSources({state,qaMints,programId}){
 return Object.entries(state.v3Settlements||{}).flatMap(([source,s])=>{
  const launch=state.launches?.[s.mint],collection=state.collections?.[source];
  if(!qaMints.includes(s.mint)||launch?.cluster!=='devnet'||launch.onchainVerified!==true||launch.pumpFeeRoute?.programId!==programId
   ||s.status!=='finalized'||collection?.signature!==source||collection.mint!==s.mint||collection.cluster!=='devnet'||collection.status!=='collected'||collection.onchainVerified!==true)return[];
  const allocated=BigInt(s.allocationPlan?.protocol?.buybackLamports||0),spent=v3BuybackSourceSpent(state,source,programId),next=v3BuybackNextOrder(state,source),remaining=allocated-spent;
  if(remaining<10000n||next.row?.signature||next.row&&next.row.status!=='queued')return[];
  return[{mint:s.mint,source,remainingLamports:String(remaining),orderKey:next.key,round:next.round}];
 }).sort((a,b)=>BigInt(a.remainingLamports)<BigInt(b.remainingLamports)?-1:BigInt(a.remainingLamports)>BigInt(b.remainingLamports)?1:a.source.localeCompare(b.source));
}
