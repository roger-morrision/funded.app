import assert from 'node:assert/strict';
import {VersionedTransaction} from '@solana/web3.js';
import {buybackHash,requireBuybackProbe,messageTemplateHash} from './buyback-worker-acceptance.mjs';
export const productionCandidateBytes=candidate=>Buffer.from(JSON.stringify(candidate,null,2)+'\n');
export function requireProductionSpec(initial,proposed){
 requireBuybackProbe(initial);requireBuybackProbe(proposed);
 const changing=new Set(['messageTemplateHash','unsignedTransactionBase64','quote','preflight']);
 if(initial.lifetimePolicy==='one-confirmed-after-template-review')changing.add('signingLifetime');
 for(const key of new Set([...Object.keys(initial),...Object.keys(proposed)]))if(!changing.has(key))assert.deepEqual(proposed[key],initial[key],`Production candidate changed immutable ${key}.`);
 if(proposed.signingLifetime){const lifetime=proposed.signingLifetime;assert.equal(initial.lifetimePolicy,'one-confirmed-after-template-review');
  assert(lifetime.commitment==='confirmed'&&Number.isSafeInteger(lifetime.minContextSlot)&&lifetime.minContextSlot>=0&&Number.isSafeInteger(lifetime.lastValidBlockHeight)&&lifetime.lastValidBlockHeight>0);
  assert.equal(VersionedTransaction.deserialize(Buffer.from(proposed.unsignedTransactionBase64,'base64')).message.recentBlockhash,lifetime.blockhash);}
 assert(BigInt(proposed.quote.maxTotalDebit)<=BigInt(initial.quote.maxTotalDebit),'Production review cannot increase the original source spend.');return proposed;
}
export function productionCandidate({initial,initialPlanDigest,transaction,quoted,built,source,mint,orderKey,round,buybackId}){
 assert.equal(source,initial.source);assert.equal(mint,initial.mint);assert.equal(orderKey,initial.orderKey);assert.equal(round,initial.round);assert.equal(buybackId,initial.buybackId);
 for(const [name,value]of [['receiptAddress',built.receipt],['vault',built.vault],['fundedMint',built.boughtMint],['pool',built.pool]])assert.equal(String(value),initial[name],`Production ${name} differs from the reviewed custody.`);
 const spec=requireProductionSpec(initial,{...structuredClone(initial),unsignedTransactionBase64:Buffer.from(transaction.serialize()).toString('base64'),
  messageTemplateHash:messageTemplateHash(transaction.message),quote:{maxTotalDebit:quoted.maxTotalDebit,minBaseAmountOut:quoted.minBaseAmountOut}});
 return{version:1,kind:'exact-production-unsigned-buyback',initialPlanDigest,source,mint,orderKey,round,buybackId,spec,
  originalTemplateHash:initial.messageTemplateHash,messageTemplateHash:spec.messageTemplateHash,messageHash:buybackHash(transaction.message.serialize()),wireHash:buybackHash(transaction.serialize()),
  limits:'Unsigned proposal only. No price/authority signature, replacement quote, blockhash or broadcast is authorized until exact parent approval.'};
}
export function waitForProductionApproval(ipc,candidate,{deadlineAt,now=Date.now,maxWaitMs=60000}={}){
 const digest=buybackHash(productionCandidateBytes(candidate)),remaining=Date.parse(deadlineAt)-now()-30000;
 assert(remaining>0,'Original QA watchdog leaves no production-review signing time.');
 return new Promise((resolve,reject)=>{let timer;
  const finish=(error,value)=>{clearTimeout(timer);ipc.off('message',receive);error?reject(error):resolve(value);};
  const receive=message=>{if(message?.type!=='approve-production-candidate')return;
   try{assert.equal(message.candidateDigest,digest,'Production candidate approval hash differs.');assert.equal(message.messageHash,candidate.messageHash);
    if(candidate.spec.lifetimePolicy==='one-confirmed-after-template-review')assert.equal(message.allowFreshSigningLifetime,true,'Explicit one-fresh-lifetime root approval is required.');
    assert(now()<Date.parse(deadlineAt)-30000,'Original QA signing deadline expired during review.');finish(null,candidate.spec);}catch(error){finish(error);}};
  ipc.on('message',receive);timer=setTimeout(()=>finish(Error('Exact production candidate approval timed out; no signing authorized.')),Math.min(remaining,maxWaitMs));
  ipc.send({type:'production-unsigned-candidate',candidateDigest:digest,candidate});
 });
}
export function awaitDurableBuybackAck(ipc,record,{type,ackType,deadlineAt,maxWaitMs=5000}={}){
 const digest=buybackHash(productionCandidateBytes(record)),remaining=Date.parse(deadlineAt)-Date.now()-30000,originalArchive=type==='signed-original-before-transport'&&ackType==='ack-signed-original';assert(Number.isFinite(remaining)&&Number.isSafeInteger(maxWaitMs)&&maxWaitMs>0&&maxWaitMs<=5000);
 // A signed original remains evidence after signing permission expires. This
 // ACK grants no signing or transport permission; their own guards stay exact.
 if(!originalArchive)assert(remaining>0,'Original signing window expired before durable seal.');
 return new Promise((resolve,reject)=>{let timer;const done=error=>{clearTimeout(timer);ipc.off('message',receive);error?reject(error):resolve(digest);};
  const receive=message=>{if(message?.type!==ackType)return;try{assert.equal(message.digest,digest);done();}catch(error){done(error);}};
  ipc.on('message',receive);timer=setTimeout(()=>done(Error('Durable buyback seal acknowledgement timed out.')),originalArchive?maxWaitMs:Math.min(maxWaitMs,remaining));ipc.send({type,digest,record});
 });
}
