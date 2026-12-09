import assert from 'node:assert/strict';
import {buybackHash,requireBuybackProbe,messageTemplateHash} from './buyback-worker-acceptance.mjs';
export const productionCandidateBytes=candidate=>Buffer.from(JSON.stringify(candidate,null,2)+'\n');
export function requireProductionSpec(initial,proposed){
 requireBuybackProbe(initial);requireBuybackProbe(proposed);
 const changing=new Set(['messageTemplateHash','unsignedTransactionBase64','quote','preflight']);
 for(const key of new Set([...Object.keys(initial),...Object.keys(proposed)]))if(!changing.has(key))assert.deepEqual(proposed[key],initial[key],`Production candidate changed immutable ${key}.`);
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
   try{assert.equal(message.candidateDigest,digest,'Production candidate approval hash differs.');assert.equal(message.messageHash,candidate.messageHash);assert(now()<Date.parse(deadlineAt)-30000,'Original QA signing deadline expired during review.');finish(null,candidate.spec);}catch(error){finish(error);}};
  ipc.on('message',receive);timer=setTimeout(()=>finish(Error('Exact production candidate approval timed out; no signing authorized.')),Math.min(remaining,maxWaitMs));
  ipc.send({type:'production-unsigned-candidate',candidateDigest:digest,candidate});
 });
}
