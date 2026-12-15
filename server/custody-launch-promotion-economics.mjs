// Fixed paid-wallet economics only. RPC ownership comes from the actual primary
// resident; no caller connection, simulator or approval callback is accepted.
import assert from 'node:assert/strict';
import {PublicKey,SystemProgram} from '@solana/web3.js';
import {TOKEN_PROGRAM_ID} from '@solana/spl-token';
import {requireDevnetGenerationCustodyResident} from './devnet-generation-custody.mjs';
import {requireDevnetGenerationAdmission} from './devnet-generation-admission.mjs';
import {requireOwnedCustodyPreparationRepository} from './postgres-store.mjs';
import {launchServiceExact as exact} from './custody-launch-service-quote.mjs';
import {decodeCustodyWire} from './custody-native-costs.mjs';
import {finalizedMessageFee} from './finalized-message-fee.mjs';
import {launchServiceMemo} from '../launch-service-fee.js';
import {trackProcessOperation} from './process-lifecycle.mjs';
const memo='MemoSq4gqABAXKb96qnH8TysNcWxMyWCqXgDLGmfcHr',key=value=>{assert(typeof value==='string'&&String(new PublicKey(value))===value&&value!==String(PublicKey.default),'Canonical promotion economic key required.');return value;};
function data(value){
 let nodes=0;const seen=new Set(),copy=(v,depth=0)=>{
  assert(++nodes<=4096&&depth<16,'Bounded paid economic request required.');if(v===null||typeof v==='boolean')return v;
  if(typeof v==='string'){assert(v.length<=16384);return v;}if(typeof v==='number'){assert(Number.isFinite(v));return v;}
  const array=Array.isArray(v);assert(v&&typeof v==='object'&&Object.getPrototypeOf(v)===(array?Array.prototype:Object.prototype)&&!seen.has(v),'Plain paid economic request required.');seen.add(v);
  const d=Object.getOwnPropertyDescriptors(v),keys=Reflect.ownKeys(d);assert(keys.length<=256);const item=k=>{assert(d[k]?.enumerable&&Object.hasOwn(d[k],'value'),'Paid economic accessors refused.');return copy(d[k].value,depth+1);};
  const out=array?(assert(keys.length===d.length.value+1),Array.from({length:d.length.value},(_,n)=>item(n))):Object.fromEntries(keys.map(k=>{assert(typeof k==='string');return[k,item(k)];}));seen.delete(v);return out;
 };return copy(value);
}
function service(request){
 const r=request.registration,claim=exact(r.launchServiceFee,['quoteId','policyHash','amountLamports','recipient']);key(r.creatorWallet);key(request.mint);key(claim.recipient);
 assert(claim.recipient!==r.creatorWallet&&typeof claim.amountLamports==='string'&&/^(0|[1-9]\d{0,9})$/.test(claim.amountLamports)&&BigInt(claim.amountLamports)<=5000000000n
  &&claim.quoteId===request.serviceQuoteId&&/^launch_service_\d+_[a-f0-9]{16}$/.test(claim.quoteId),'Canonical paid launch service quote required.');return claim;
}
// Independent creator reconstruction remains mandatory upstream. This pure
// check additionally proves zero financial transfer, exact final fee memo and
// positive canonical legacy burn; it is not a native/SQL approval capability.
export function verifyPromotionZeroServiceMessage(value){
 const request=data(value),claim=service(request),wire=decodeCustodyWire(request.transactionBase64),message=wire.transaction.message;
 assert(claim.amountLamports==='0'&&message.version===0&&!wire.signatures.length&&wire.requiredSigners.length===2&&wire.requiredSigners[0]===request.registration.creatorWallet&&wire.requiredSigners[1]===request.mint,'Exact unsigned zero-fee paid original required.');
 const instructions=message.compiledInstructions,program=ix=>{const result=message.staticAccountKeys[ix.programIdIndex];assert(result,'Canonical static invoked program required.');return String(result);};
 assert(instructions.every(ix=>program(ix)!==String(SystemProgram.programId)),'Zero service fee cannot contain a System financial instruction.');
 const markers=instructions.filter(ix=>program(ix)===memo),last=instructions.at(-1);
 assert(markers.length===1&&markers[0]===last&&last.accountKeyIndexes.length===0&&Buffer.from(last.data).equals(Buffer.from(launchServiceMemo(request.mint,claim.quoteId))),'Exact final zero-fee service memo required.');
 const burns=instructions.filter(ix=>program(ix)===String(TOKEN_PROGRAM_ID)&&ix.data.length===10&&ix.data[0]===15),amount=request.registration.creatorLaunchBurn.amountTokens;
 assert(burns.length===1&&Number.isSafeInteger(amount)&&amount>0&&burns[0].data[9]<=18&&Buffer.from(burns[0].data).readBigUInt64LE(1)===BigInt(amount)*10n**BigInt(burns[0].data[9]),'Positive unchanged RICH burn required with zero SOL service fee.');
}
export function reviewPromotionLaunchEconomics(options){return trackProcessOperation('promotion-launch-economics',async()=>{
 const {custodyResident,request:input,walletTransactionBase64}=exact(options,['custodyResident','request','walletTransactionBase64']),actual=requireDevnetGenerationCustodyResident(custodyResident),{store,generation,rewardStore,policy}=actual,
  context=requireDevnetGenerationAdmission(generation).context,repository=requireOwnedCustodyPreparationRepository(store),request=data(input),claim=service(request),g=policy.generation,{connection}=context;
 const check=()=>{assert.equal(requireDevnetGenerationCustodyResident(custodyResident),actual);assert.equal(requireDevnetGenerationAdmission(generation).context,context);assert.equal(context.store,store);assert.equal(requireOwnedCustodyPreparationRepository(store),repository);generation.assertStoreBindings({store,rewardStore});};check();
 const wire=decodeCustodyWire(walletTransactionBase64===null?request.transactionBase64:walletTransactionBase64),original=decodeCustodyWire(request.transactionBase64),creator=request.registration.creatorWallet,authority=key(g.deployment.authority),positive=claim.amountLamports!=='0';
 assert((walletTransactionBase64===null||typeof walletTransactionBase64==='string')&&!original.signatures.length&&wire.signatures.length===(walletTransactionBase64===null?0:2)&&wire.message.equals(original.message)&&wire.requiredSigners.length===2&&wire.requiredSigners[0]===creator&&wire.requiredSigners[1]===request.mint&&new Set([creator,request.mint,authority]).size===3,'Exact paid wallet economics original required.');
 if(!positive)verifyPromotionZeroServiceMessage(request);
 const addresses=positive?[creator,claim.recipient,authority]:[creator,authority];assert(new Set(addresses).size===addresses.length,'Positive service treasury must remain distinct.');
 const fee=await finalizedMessageFee(connection,wire.transaction.message,g.baseline.slot);check();assert(fee.value<=50000,'Paid creator network fee outside bounds.');
 const before=await connection.getMultipleAccountsInfoAndContext(addresses.map(a=>new PublicKey(a)),{commitment:'finalized',minContextSlot:fee.context.slot});check();
 assert(Number.isSafeInteger(before?.context?.slot)&&before.context.slot>=fee.context.slot&&before.value?.length===addresses.length,'Contextual paid creator balances required.');
 const after=await connection.simulateTransaction(wire.transaction,{commitment:'finalized',sigVerify:Boolean(walletTransactionBase64),replaceRecentBlockhash:false,minContextSlot:before.context.slot,accounts:{encoding:'base64',addresses}});check();
 assert(Number.isSafeInteger(after?.context?.slot)&&after.context.slot>=before.context.slot&&after.value?.err===null&&after.value.accounts?.length===addresses.length,'Exact paid creator simulation required.');
 const lamports=account=>{assert(Number.isSafeInteger(account?.lamports)&&account.lamports>=0,'Exact paid balance required.');return BigInt(account.lamports);};
 const delta=after.value.accounts.map((account,n)=>lamports(account)-(positive&&n===1&&before.value[n]===null?0n:lamports(before.value[n]))),credit=positive?delta[1]:0n;
 assert(-delta[0]>=BigInt(fee.value)+BigInt(claim.amountLamports)&&credit===BigInt(claim.amountLamports)&&delta[positive?2:1]===0n,'Paid creator debit, service credit or authority balance differs.');
 return{creatorDebitLamports:String(-delta[0]),networkFeeLamports:String(fee.value),treasuryCreditLamports:String(credit)};
});}
