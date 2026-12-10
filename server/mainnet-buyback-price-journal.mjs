import assert from 'node:assert/strict';
import {readFile,lstat,open,rename,unlink,realpath} from 'node:fs/promises';
import {dirname,resolve} from 'node:path';import {randomUUID} from 'node:crypto';
import {PublicKey,VersionedTransaction} from '@solana/web3.js';import nacl from 'tweetnacl';import bs58 from 'bs58';
import {decodeBuybackRequest} from './price-signer-review.mjs';
import {fenceRewardLedgerDirectory} from './reward-store-durability.mjs';
import {mainnetBuybackDigest} from './mainnet-buyback-price-admission.mjs';
async function existing(path,max=64000000){const info=await lstat(path);assert(info.isFile()&&!info.isSymbolicLink()&&info.nlink===1&&info.size>0&&info.size<=max&&await realpath(path)===resolve(path));const bytes=await readFile(path);assert.equal(bytes.length,info.size);return bytes;}
function validate(state,{contextHash,policy}){
 assert(state?.schemaVersion===1&&state.contextHash===contextHash&&Number.isSafeInteger(state.sequence)&&state.sequence>=0&&state.attempts&&Object.getPrototypeOf(state.attempts)===Object.prototype);
 for(const[hash,row]of Object.entries(state.attempts)){
  assert(/^[a-f0-9]{64}$/.test(hash)&&row.messageHash===hash&&['reserved','signed','finalized','expired-absent'].includes(row.status));
  assert(Number.isSafeInteger(row.at)&&Number.isSafeInteger(row.slot)&&row.slot>0&&/^[1-9]\d*$/.test(row.quote)&&BigInt(row.quote)<=BigInt(policy.maxOrderLamports)&&/^[1-9]\d*$/.test(row.minimum));
  const raw=Buffer.from(row.transactionBase64,'base64');assert(raw.length<=1232&&raw.toString('base64')===row.transactionBase64);const tx=VersionedTransaction.deserialize(raw),message=tx.message.serialize();
  assert(tx.message.version===0&&tx.message.header.numRequiredSignatures===2&&tx.signatures.every(s=>s.every(v=>v===0))&&String(tx.message.staticAccountKeys[0])===policy.authority&&String(tx.message.staticAccountKeys[1])===policy.priceSigner&&mainnetBuybackDigest(Buffer.from(message))===hash&&row.blockhash===tx.message.recentBlockhash);
  const ix=tx.message.compiledInstructions.at(-1),args=decodeBuybackRequest(Buffer.from(ix.data));assert(String(tx.message.staticAccountKeys[ix.programIdIndex])===policy.programId&&args.configured&&args.quote===BigInt(row.quote)&&args.minimum===BigInt(row.minimum));
  for(const name of ['vault','receipt'])assert.equal(new PublicKey(row[name]).toBase58(),row[name]);
  if(['signed','finalized'].includes(row.status)||row.priceSignature!==undefined){const signature=Buffer.from(row.priceSignature||'','base64');assert(signature.length===64&&signature.toString('base64')===row.priceSignature&&nacl.sign.detached.verify(message,signature,new PublicKey(policy.priceSigner).toBytes()));}
  if(row.fullTransactionBase64!==undefined){const full=Buffer.from(row.fullTransactionBase64,'base64');assert(full.length<=1232&&full.toString('base64')===row.fullTransactionBase64);const original=VersionedTransaction.deserialize(full);assert(Buffer.from(original.message.serialize()).equals(Buffer.from(message))&&original.signatures.length===2);for(let i=0;i<2;i++)assert(nacl.sign.detached.verify(message,original.signatures[i],original.message.staticAccountKeys[i].toBytes()));assert.equal(bs58.encode(original.signatures[0]),row.signature);assert(Buffer.from(original.signatures[1]).equals(Buffer.from(row.priceSignature,'base64')));}
  if(row.status==='finalized')assert(row.resolution?.type==='finalized'&&Number.isSafeInteger(row.resolution.slot)&&row.resolution.slot>=row.slot&&/^[1-9]\d*$/.test(row.resolution.spentLamports)&&BigInt(row.resolution.spentLamports)<=BigInt(row.quote));
  if(row.status==='expired-absent')assert(row.resolution?.type==='expired-absent'&&Number.isSafeInteger(row.resolution.slot)&&row.resolution.slot>=row.slot);
  if(row.originalStatusEvidence!==undefined){const proof=row.originalStatusEvidence;assert(row.fullTransactionBase64&&proof.classification==='finalized-failed'&&proof.signature===row.signature&&Number.isSafeInteger(proof.slot)&&proof.slot>=row.slot&&proof.status?.confirmationStatus==='finalized'&&proof.status.slot===proof.slot&&proof.status.err!==null&&mainnetBuybackDigest(proof.status.err)===mainnetBuybackDigest(proof.transactionError)&&/^(0|[1-9]\d*)$/.test(proof.networkFeeLamports)&&BigInt(proof.payerDeltaLamports)===-BigInt(proof.networkFeeLamports));}
  if(row.status==='expired-absent')assert(row.resolution.originalStatus===(row.originalStatusEvidence?'finalized-failed':'not-observed'),'Price exposure resolution must preserve original transaction classification.');
 }
 return state;
}
export async function openMainnetBuybackPriceJournal({path,witnessPath,expectedWitnessSha256,contextHash,policy}){
 assert(path!==witnessPath&&/^[a-f0-9]{64}$/.test(expectedWitnessSha256));
 const lockPath=path+'.lock',token=JSON.stringify({version:1,pid:process.pid,token:randomUUID()}),lock=await open(lockPath,'wx',0o600);try{await lock.writeFile(token);await lock.sync();}finally{await lock.close();}
 const release=async()=>{assert.equal(await readFile(lockPath,'utf8'),token,'Journal lock ownership changed.');await unlink(lockPath);await fenceRewardLedgerDirectory(dirname(path));};
 let bytes,witnessBytes,state,poisoned=false,closed=false;
 try{bytes=await existing(path);witnessBytes=await existing(witnessPath,16384);assert.equal(mainnetBuybackDigest(witnessBytes),expectedWitnessSha256);state=validate(JSON.parse(bytes),{contextHash,policy});const witness=JSON.parse(witnessBytes);assert(witness.schemaVersion===1&&witness.contextHash===contextHash&&witness.sequence===state.sequence&&witness.journalSha256===mainnetBuybackDigest(bytes));}
 catch(error){await release();throw error;}
 async function disk(){assert(!closed&&!poisoned,'Journal is closed or uncertain.');assert.equal(await readFile(lockPath,'utf8'),token);assert((await existing(path)).equals(bytes),'Journal changed outside this owner.');assert((await existing(witnessPath,16384)).equals(witnessBytes),'External restore witness changed.');}
 async function replace(file,data){const temp=file+'.'+randomUUID()+'.tmp',h=await open(temp,'wx',0o600);try{await h.writeFile(data);await h.sync();}finally{await h.close();}await rename(temp,file);await fenceRewardLedgerDirectory(dirname(file));}
 async function publish(change){await disk();const next=structuredClone(state);change(next);next.sequence++;validate(next,{contextHash,policy});const data=Buffer.from(JSON.stringify(next,null,2)+'\n'),witness=Buffer.from(JSON.stringify({schemaVersion:1,contextHash,sequence:next.sequence,journalSha256:mainnetBuybackDigest(data)}));
  try{await replace(path,data);await replace(witnessPath,witness);bytes=data;witnessBytes=witness;state=next;await disk();}catch(error){poisoned=true;throw error;}}
 return{
  async reserve(review,{transactionBase64,now=Date.now()}){await disk();assert(!state.attempts[review.messageHash],'Original request already exists; reconcile without replacement.');
   assert(!Object.values(state.attempts).some(row=>row.vault===review.vault&&['reserved','signed'].includes(row.status)),'This vault has an unresolved original.');
   const charged=Object.values(state.attempts).filter(row=>['reserved','signed'].includes(row.status)||row.status==='finalized'&&row.at>now-86400000).reduce((sum,row)=>sum+BigInt(row.quote),0n);assert(charged+BigInt(review.quote)<=BigInt(policy.maxDailyLamports),'Daily and unresolved signing debit exceeds policy.');
   const row={status:'reserved',at:now,messageHash:review.messageHash,transactionBase64,quote:review.quote,minimum:review.minimum,vault:review.vault,receipt:review.receipt,blockhash:review.blockhash,slot:review.slot};await publish(next=>{next.attempts[row.messageHash]=row;});return structuredClone(row);},
  async signed(hash,signature){await disk();assert(state.attempts[hash]?.status==='reserved');await publish(next=>{next.attempts[hash].status='signed';next.attempts[hash].priceSignature=Buffer.from(signature).toString('base64');});},
  async original(hash){await disk();const row=state.attempts[hash];assert(row);return structuredClone(row);},
  async attachOriginal(hash,encoded,signature){await disk();const row=state.attempts[hash];assert(row?.status==='signed');if(row.fullTransactionBase64!==undefined){assert.equal(row.fullTransactionBase64,encoded,'Original signed bytes cannot be replaced.');assert.equal(row.signature,signature);return;}await publish(next=>{next.attempts[hash].fullTransactionBase64=encoded;next.attempts[hash].signature=signature;});},
  async observeFinalizedFailure(hash,evidence){await disk();const row=state.attempts[hash];assert(row?.status==='signed');if(row.originalStatusEvidence){assert.equal(mainnetBuybackDigest(row.originalStatusEvidence),mainnetBuybackDigest(evidence),'Original finalized failure evidence changed.');return;}await publish(next=>{next.attempts[hash].originalStatusEvidence=structuredClone(evidence);});},
  async resolve(hash,resolution){await disk();assert(state.attempts[hash]?.status==='signed'||state.attempts[hash]?.status==='reserved'&&resolution.type==='expired-absent');assert(['finalized','expired-absent'].includes(resolution.type));if(resolution.type==='finalized')assert(!state.attempts[hash].originalStatusEvidence,'A finalized failed original cannot become a successful payment.');await publish(next=>{next.attempts[hash].status=resolution.type;next.attempts[hash].resolution=structuredClone(resolution);});},
  async checkpoint(){await disk();return{contextHash,sequence:state.sequence,journalSha256:mainnetBuybackDigest(bytes),restoreWitnessSha256:mainnetBuybackDigest(witnessBytes)};},
  async close(){if(closed)return;await release();closed=true;},
 };
}
