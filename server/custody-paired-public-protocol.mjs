// Typed boundaries only. The primary remains the sole source of claim terms,
// wallet archive state, signing eligibility, transport and terminal proofs.
import assert from 'node:assert/strict';
import {PublicKey} from '@solana/web3.js';
import bs58 from 'bs58';
import {TOKEN_PROGRAM_ID,TOKEN_2022_PROGRAM_ID,NATIVE_MINT,NATIVE_MINT_2022} from '@solana/spl-token';
import {pairedClaimUnits} from './paired-claim-intent.mjs';
import {pairedData,pairedFundingSelector} from './custody-paired-source.mjs';
import {decodeCustodyWire} from './custody-native-costs.mjs';

const hex=v=>typeof v==='string'&&/^[a-f0-9]{64}$/.test(v);
const address=v=>typeof v==='string'&&String(new PublicKey(v))===v;
const generation=v=>typeof v==='string'&&/^[a-zA-Z0-9_-]{1,96}$/.test(v);
const ids=['preparationId','intentId','messageHash'];
const selector=['schemaVersion','kind','mint','wallet'];
const originalOf=value=>Object.fromEntries(ids.map(k=>[k,value[k]]));
function original(value){
 const input=pairedData(value,ids);assert(ids.every(k=>hex(input[k])));
 return Object.freeze(input);
}
export function pairedPublicRequest(value){
 const action=value&&Object.getOwnPropertyDescriptor(value,'action')?.value;
 assert(['prepare','submit-wallet','execute','recover'].includes(action));
 const keys=['schemaVersion','action'];
 if(action!=='prepare')keys.push('generationId',...ids);
 if(action==='submit-wallet')keys.push('walletTransactionBase64');
 const input=pairedData(value,keys);
 assert(input.schemaVersion===1);
 if(action!=='prepare'){assert(generation(input.generationId));original(originalOf(input));}
 if(action==='submit-wallet')assert(typeof input.walletTransactionBase64==='string'&&input.walletTransactionBase64.length>0&&input.walletTransactionBase64.length<=1644);
 return Object.freeze(input);
}
export function pairedInspectionScope(value,descriptor){
 const input=pairedData(value,[...selector,'expiresAt','generationId','generationIdentityDigest','original']);
 pairedFundingSelector(Object.fromEntries(selector.map(k=>[k,input[k]])));
 assert(generation(input.generationId)&&input.generationId===descriptor.generationId&&hex(input.generationIdentityDigest)
  &&input.generationIdentityDigest===descriptor.generationIdentityDigest&&Number.isSafeInteger(input.expiresAt)&&input.expiresAt>Date.now());
 if(input.original!==null)input.original=original(input.original);
 return Object.freeze(input);
}
function wireOf(encoded,item,authority){
 const wire=decodeCustodyWire(encoded);
 assert(wire.messageHash===item.messageHash&&item.wallet!==authority);
 assert.deepEqual(wire.requiredSigners,[item.wallet,authority]);
 return wire;
}
export function pairedWalletWire(encoded,item,authority){
 const wire=wireOf(encoded,item,authority);
 assert(wire.signatures.length===1&&wire.signatures[0].publicKey===item.wallet);
 return encoded;
}
const terms=['level','quoteMint','tokenProgram','decimals','intendedAmountUnits'];
function checkTerms(item,scope){
 for(const key of selector)assert.equal(item[key],scope[key]);
 assert(item.financialAdmission===false&&hex(item.intentId)&&hex(item.messageHash));
 assert(item.status==='unsealed'?item.preparationId===null:hex(item.preparationId));
 assert(scope.kind==='creator'?item.level===null:[1,2,3].includes(item.level));
 assert(address(item.quoteMint)&&![String(NATIVE_MINT),String(NATIVE_MINT_2022),item.mint].includes(item.quoteMint)
  &&[String(TOKEN_PROGRAM_ID),String(TOKEN_2022_PROGRAM_ID)].includes(item.tokenProgram));
 assert(Number.isInteger(item.decimals)&&item.decimals>=0&&item.decimals<=255);
 pairedClaimUnits(item.intendedAmountUnits,true);
}
export function pairedPromptResponse(value,scope,authority){
 const result=pairedData(value,['schemaVersion','generationId','results','financialAdmission']);
 assert(result.schemaVersion===1&&result.generationId===scope.generationId&&result.financialAdmission===false&&scope.original===null);
 assert(Array.isArray(result.results)&&result.results.length<=(scope.kind==='creator'?1:3));
 const seen=new Set();
 result.results=Array.from(result.results,raw=>{
  const prompt=Object.getOwnPropertyDescriptor(raw,'status')?.value==='awaiting-wallet-signature';
  const item=pairedData(raw,[...selector,...ids,...terms,'networkFeeLamports','maximumWalletDebitLamports','status','financialAdmission',
   ...(prompt?['blockhash','lastValidBlockHeight','unsignedTransactionBase64']:['originalOnly'])]);
  checkTerms(item,scope);
  for(const key of [...ids,'level']){
   const id=key+':'+item[key];assert(!seen.has(id));seen.add(id);
  }
  assert(pairedClaimUnits(item.maximumWalletDebitLamports,true)>=pairedClaimUnits(item.networkFeeLamports,true));
  if(prompt){
   const wire=wireOf(item.unsignedTransactionBase64,item,authority);
   assert(!wire.signatures.length&&wire.transaction.message.recentBlockhash===item.blockhash
    &&Number.isSafeInteger(item.lastValidBlockHeight)&&item.lastValidBlockHeight>0);
   const keys=wire.transaction.message.staticAccountKeys.map(String);
   assert([item.mint,item.quoteMint,item.tokenProgram].every(key=>keys.includes(key)));
  }else assert(item.status==='recovery-only'&&item.originalOnly===true);
  return Object.freeze(item);
 });
 return result;
}
export function pairedInspectionResponse(value,scope){
 const result=pairedData(value,['schemaVersion','generationId','generationIdentityDigest','results','originalOnly','financialAdmission']);
 assert(result.schemaVersion===1&&result.generationId===scope.generationId&&result.generationIdentityDigest===scope.generationIdentityDigest
  &&result.originalOnly===true&&result.financialAdmission===false&&Array.isArray(result.results));
 assert(scope.original?result.results.length===1:result.results.length<=(scope.kind==='creator'?1:3));
 const seen=new Set();
 result.results=Array.from(result.results,raw=>{
  const item=pairedData(raw,[...selector,...ids,...terms,'networkFeeLamports','status','financialAdmission']);
  assert(['unsealed','prepared','wallet-archived','uninvoked','recovery-only','expired'].includes(item.status));
  checkTerms(item,scope);pairedClaimUnits(item.networkFeeLamports,true);
  if(scope.original)assert.deepEqual(originalOf(item),scope.original);
  for(const key of [...ids,'level']){
   if(key==='preparationId'&&item.status==='unsealed')continue;
   const id=key+':'+item[key];assert(!seen.has(id));seen.add(id);
  }
  return Object.freeze(item);
 });
 return result;
}
export function pairedActionResponse(value,scope,saved){
 const status=Object.getOwnPropertyDescriptor(value,'status')?.value;
 const keys=['schemaVersion',...ids,'status','originalOnly','financialAdmission'];
 if(status==='paid'||status==='failed'){
  keys.push('signature','quoteMint','tokenProgram','decimals');
  if(status==='paid')keys.push('wallet','mint','kind','level','amountUnits');
  else keys.push('networkFeeLamports','transactionSlot');
 }else assert(['verification-pending','prepared','wallet-archived','expired'].includes(status));
 const result=pairedData(value,keys);assert.deepEqual(originalOf(result),scope.original);assert.deepEqual(originalOf(saved),scope.original);
 assert(result.schemaVersion===1&&result.originalOnly===true&&result.financialAdmission===false);
 if(status==='paid'||status==='failed'){
  assert(typeof result.signature==='string'&&result.signature.length<=88&&bs58.decode(result.signature).length===64);
  for(const k of ['quoteMint','tokenProgram','decimals'])assert.equal(result[k],saved[k]);
  if(status==='paid'){
   for(const k of ['wallet','mint','kind'])assert(result[k]===scope[k]&&result[k]===saved[k]);
   assert.equal(result.level,saved.level);assert.equal(result.amountUnits,saved.intendedAmountUnits);
   pairedClaimUnits(result.amountUnits,true);
  }else{
   assert(Number.isSafeInteger(result.transactionSlot)&&result.transactionSlot>0);
   assert.equal(result.networkFeeLamports,saved.networkFeeLamports);pairedClaimUnits(result.networkFeeLamports,true);
  }
 }
 return result;
}

// The action belongs to this one inspection. In particular a new prepare
// cannot turn an interrupted action into a second signing or send attempt.
export function pairedNextAction(request,scope,results){
 const input=pairedPublicRequest(request);
 if(input.action==='prepare'){
  assert(scope.original===null);
  return results.some(i=>!['prepared','unsealed'].includes(i.status))?'inspect':'prepare';
 }
 assert(input.generationId===scope.generationId&&results.length===1);
 assert.deepEqual(originalOf(input),scope.original);assert.deepEqual(originalOf(results[0]),scope.original);
 const {status}=results[0];
 if(input.action==='submit-wallet')return 'submit-wallet';
 if(input.action==='recover')return 'recover';
 if(['wallet-archived','uninvoked'].includes(status))return 'execute';
 assert(['recovery-only','expired'].includes(status));
 return 'recover';
}
export function pairedArchiveResponse(value,scope){
 const late=Object.getOwnPropertyDescriptor(value,'status')?.value==='recovery-only';
 const result=pairedData(value,['schemaVersion',...ids,'status','financialAdmission',...(late?['originalOnly']:[])]);
 assert(result.schemaVersion===1&&result.financialAdmission===false&&(late?result.originalOnly===true:result.status==='wallet-archived'));
 assert.deepEqual(originalOf(result),scope.original);return result;
}
