// Enforce progress at the owned transaction boundary, including callers which
// bypass the handoff library. Existing signature bytes are immutable history.
import assert from 'node:assert/strict';
import {VersionedTransaction} from '@solana/web3.js';
import bs58 from 'bs58';
import {mainnetLaunchDigest,exactLaunchObject} from './mainnet-launch-admission.mjs';
import {assembleMainnetLaunchSignatures} from './mainnet-launch-signatures.mjs';
import {preserveMainnetLaunchTransport} from './mainnet-launch-transport-preservation.mjs';

const pins=p=>Object.fromEntries(['unsignedTransactionBase64','messageHash','intentHash','proposalHash','requiredSigners'].map(k=>[k,p[k]]));
function checkedHandoff(h,original){
 exactLaunchObject(h,['version','revision','transactionBase64','transactionHash','intentHash','proposalHash','messageHash']);
 assert(h.version===1&&Number.isSafeInteger(h.revision)&&h.revision>=1&&h.revision<=original.requiredSigners.length,'Cumulative handoff revision differs.');
 for(const key of ['intentHash','proposalHash','messageHash'])assert.equal(h[key],original[key],'Cumulative handoff original pins differ.');
 const assembled=assembleMainnetLaunchSignatures({original,baseTransactionBase64:h.transactionBase64});
 assert.equal(assembled.transactionHash,h.transactionHash,'Cumulative handoff hash differs.');
 assert(original.requiredSigners.length-assembled.missingSigners.length>=h.revision,'Cumulative handoff revision exceeds signer contributions.');
 return assembled;
}

export function preserveMainnetLaunchProgress(prior,row){
 preserveMainnetLaunchTransport(prior,row);
 const original=pins(prior.proposal),before=prior.signatureHandoff,after=row.signatureHandoff;
 if(before!==undefined){
  checkedHandoff(before,original);assert(after!==undefined,'Cumulative signature handoff cannot be removed.');
 }
 if(after!==undefined){
  const assembled=checkedHandoff(after,original);
  if(mainnetLaunchDigest(before??null)!==mainnetLaunchDigest(after)){
   assert(prior.status==='prepared'&&row.status==='prepared'&&prior.transactionBase64===undefined&&row.transactionBase64===undefined&&!prior.finalized&&!prior.finalizedFailure,'Archived or closed originals cannot accept new signature handoffs.');
   assert.equal(after.revision,(before?.revision??0)+1,'Cumulative handoff revision must advance once.');
   const base=before?.transactionBase64??original.unsignedTransactionBase64;
   const cumulative=assembleMainnetLaunchSignatures({original,baseTransactionBase64:base,fragments:[after.transactionBase64]});
   assert.equal(cumulative.transactionBase64,after.transactionBase64,'Cumulative handoff removed a prior signature.');
   assert.notEqual(cumulative.transactionHash,cumulative.baseTransactionHash,'Cumulative handoff requires a new signature contribution.');
  }
  assert(assembled.transactionBase64===after.transactionBase64);
 }
 if(row.transactionBase64!==undefined){
  const signed=assembleMainnetLaunchSignatures({original,baseTransactionBase64:after?.transactionBase64??original.unsignedTransactionBase64,fragments:[row.transactionBase64]});
  assert(signed.cryptographicallyComplete&&signed.transactionBase64===row.transactionBase64,'Archived original must preserve every cumulative signature and be complete.');
  assert.equal(row.signedWireSha256,signed.transactionHash,'Archived original signed wire hash differs.');
  const tx=VersionedTransaction.deserialize(Buffer.from(row.transactionBase64,'base64'));
  assert.equal(row.signature,bs58.encode(tx.signatures[0]),'Archived original signature identity differs.');
 }
}
