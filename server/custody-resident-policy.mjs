// Fixed signer policy over a retained owned message. No key or SourcePermit.
import assert from 'node:assert/strict';
import {readFileSync} from 'node:fs';
import {PublicKey} from '@solana/web3.js';
import {requireCustodyResidentRole,assertCustodyResidentRoleCurrent} from './custody-resident-role.mjs';
import {requireDevnetGenerationAdmission} from './devnet-generation-admission.mjs';
import {requireOwnedCustodyReservationRepository,requirePostgresStoreIdentity} from './postgres-store.mjs';
import {decodeMessage,evaluate,adminWalletSet} from './signer-policy.mjs';
import {decodeCustodyWire,verifyCustodyNativeQuote,requireCustodyNativeQuote,custodyHash} from './custody-native-costs.mjs';
import {requireCustodyPayerCompatibility} from './custody-budget-policy.mjs';
const policies=new WeakMap(),HARD=/^(program-loader|token-set-authority|token-delegate|system-authority-change|router-|treasury-|signer-not-required)/;
function roots(env){if(!env.FUNDED_SIGNER_REWARD_ROOTS_FILE)return null;try{return new Set(readFileSync(env.FUNDED_SIGNER_REWARD_ROOTS_FILE,'utf8').split(/\s+/).map(s=>s.toLowerCase()).filter(s=>/^[a-f0-9]{64}$/.test(s)));}catch{return new Set();}}
export function requireCustodyResidentPolicy(value,pins={}){
 const saved=policies.get(value);assert(saved,'Actual private resident policy evidence required.');requireCustodyResidentRole(saved.binding,{store:saved.store,generation:saved.generation,publicKey:saved.data.publicKey});
 for(const[k,v]of Object.entries(pins))if(k==='store')assert.equal(requirePostgresStoreIdentity(v),saved.identity,'Resident policy actual store differs.');else if(k==='generation')assert.equal(saved.generation,v,'Resident policy generation owner differs.');else assert.equal(saved.data[k],v,'Resident policy custody pins differ.');return structuredClone(saved.data);
}
export function evaluateCustodyResidentPolicy(value,{store,publicKey,reservationId,messageHash,quoteHash,metadata,databaseNow}){
 const data=requireCustodyResidentPolicy(value,{store,publicKey,reservationId,messageHash,quoteHash}),saved=policies.get(value),owner=requireCustodyResidentRole(saved.binding);assert(Number.isSafeInteger(databaseNow)&&databaseNow>0&&Array.isArray(metadata));
 const history=metadata.flatMap(row=>(row.signerInvocations||[]).filter(i=>i.publicKey===publicKey).map(i=>({at:i.startedAt,outflow:i.policy?.outflowLamports||'0',unknown:row.terminalSlot===null}))),usage={lamports:at=>history.filter(h=>h.unknown||h.at>at-86400000).reduce((n,h)=>n+BigInt(h.outflow),0n),count:(at,window)=>history.filter(h=>h.unknown||h.at>at-window).length};
 const result=evaluate({role:owner.role,signer:publicKey,decoded:saved.decoded,env:owner.env,usage,now:databaseNow,adminWallets:adminWalletSet(owner.env),simulatedOutflow:saved.simulatedOutflow,approvedRewardRoots:saved.roots}),observe=String(owner.env.FUNDED_SIGNER_ENFORCE||'all')==='treasury',blocking=result.violations.filter(rule=>!observe||owner.role.startsWith('treasury-')||HARD.test(rule));assert(blocking.length===0,'Fixed resident signer policy refused: '+blocking.join(', '));
 return{policyChecked:true,role:owner.role,signer:publicKey,at:databaseNow,feePayer:saved.decoded.feePayer,programs:result.programs,outflowLamports:String(result.outflow),simulated:saved.simulatedOutflow!==null,violations:result.violations,decision:'signed',messageHash:data.messageHash,quoteHash:data.quoteHash,freshNativeQuoteHash:data.freshNativeQuoteHash};
}
export async function verifyCustodyResidentPolicy(options){
 try{
  assert(options&&Object.keys(options).sort().join('|')==='authority|binding|genesisHash|reservationId');const {binding,...scope}=options,owner=await assertCustodyResidentRoleCurrent(binding),{store,generation,publicKey,role}=owner;assert(['authority','keeper','referral','community-app-owner'].includes(role),'Treasury needs its separate fixed policy adapter.');
  const repository=requireOwnedCustodyReservationRepository(store),row=await repository.read(scope);assert(row?.quote.activeGeneration&&row.requiredSigners.includes(publicKey)&&!row.walletContributions.some(s=>s.publicKey===publicKey)&&row.request.generationIdentityDigest===generation.publicDescriptor().generationIdentityDigest,'Actual reserved native resident signer required.');
  if(role==='community-app-owner')assert(row.request.adapter.kind==='community-approval-v1'&&row.request.family==='community'&&row.request.phase==='approve'&&row.quote.additionalCustodyPayers?.some(p=>p.role===role&&p.payer===publicKey)&&row.quote.payerLiabilities?.some(p=>p.payer===publicKey&&p.floorLamports==='500000000'&&p.floorComparison==='gte'&&BigInt(p.maximumDebitLamports)<=2000000n),'App-owner policy is restricted to its fixed native community approval.');
  const fresh=await verifyCustodyNativeQuote({store,generation,request:row.request});assert(fresh,'Current fixed native signer quote required.');const native=requireCustodyNativeQuote(fresh,{store,requestHash:row.requestHash,messageHash:row.messageHash});assert(BigInt(native.maximumAuthorityDebitLamports)<=BigInt(row.quote.maximumAuthorityDebitLamports)&&BigInt(native.maximumWalletDebitLamports)<=BigInt(row.quote.maximumWalletDebitLamports));
  requireCustodyPayerCompatibility(row.quote.payerLiabilities,native.payerLiabilities);
  const wire=decodeCustodyWire(row.request.transactionBase64),version=wire.transaction.message.version===0?'v0':'legacy',decoded=decodeMessage(wire.message,version);let simulatedOutflow=null;
  // Preserve maintained optional simulation semantics. Fixed native monetary
  // cost verification remains mandatory when simulation is absent.
  try{const {connection}=requireDevnetGenerationAdmission(generation).context,before=await connection.getBalanceAndContext(new PublicKey(publicKey),{commitment:'finalized',minContextSlot:native.balance.slot}),result=await connection.simulateTransaction(wire.transaction,{sigVerify:false,replaceRecentBlockhash:false,commitment:'finalized',minContextSlot:before.context.slot,accounts:{encoding:'base64',addresses:[publicKey]}});if(result.value?.err===null&&Number.isSafeInteger(before.value)&&before.value>=0&&Number.isSafeInteger(result.context?.slot)&&result.context.slot>=before.context.slot&&Number.isSafeInteger(result.value.accounts?.[0]?.lamports)&&result.value.accounts[0].lamports>=0)simulatedOutflow=BigInt(Math.max(0,before.value-result.value.accounts[0].lamports));}catch{}
  await assertCustodyResidentRoleCurrent(binding,{store,generation,publicKey});const value=Object.freeze({}),data={version:1,reservationId:row.reservationId,generationId:row.request.generationId,generationIdentityDigest:row.request.generationIdentityDigest,publicKey,role,messageHash:row.messageHash,quoteHash:custodyHash(row.quote),freshNativeQuoteHash:custodyHash(native),financialAdmission:false};policies.set(value,{binding,store,generation,identity:requirePostgresStoreIdentity(store),data,decoded,simulatedOutflow,roots:roots(owner.env)});return value;
 }catch{return null;}
}
