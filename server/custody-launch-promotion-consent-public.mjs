// Pure public projection/crypto only. Captured bindings and timestamps are data,
// not proof of SQL ownership, pre-send persistence, finality or source admission.
// The private publisher must establish those facts before sealing this projection.
import assert from 'node:assert/strict';
import {createHash} from 'node:crypto';
import {isDeepStrictEqual as same} from 'node:util';
import {PublicKey,MessageV0,VersionedTransaction} from '@solana/web3.js';
import nacl from 'tweetnacl';
import bs58 from 'bs58';
import {canonicalLaunchPolicy,launchPolicyStatement} from '../launch-policy-auth.js';
import {newLaunchAgencySelection} from '../config/marketing-agency.js';
import {SOLANA_GENESIS} from '../solana-network.js';
import {allocationAuditHash} from './allocation-audit-hash.mjs';

const fields=['version','kind','binding','walletPreparationId','consentId','reviewHash','launchPolicyHash','messageHash','wireHash','signature','policyStatement','policySignature','createdAt','reviewExpiresAt'];
const bindingFields=['generationId','generationIdentityDigest','genesisHash','programId','programDataSha256','authority'];
const privateFields=['version','kind','binding','walletPreparationId','mint','creator','messageHash','wireHash','reviewHash','launchPolicyHash','policyStatement','policySignature','signature','reviewExpiresAt','reviewFacts','preparationId','createdAt'];
const hash=bytes=>createHash('sha256').update(bytes).digest('hex'),hex=value=>typeof value==='string'&&/^[a-f0-9]{64}$/.test(value);
function own(value){
 assert(value&&Object.getPrototypeOf(value)===Object.prototype,'Plain own promotion consent data required.');const d=Object.getOwnPropertyDescriptors(value);
 assert(Reflect.ownKeys(d).every(k=>typeof k==='string'&&!['__proto__','constructor','prototype'].includes(k)&&d[k].enumerable&&Object.hasOwn(d[k],'value')),'Promotion consent accessors, symbols and hidden fields refused.');
 return Object.fromEntries(Object.keys(d).map(k=>[k,d[k].value]));
}
function exact(value,names){const v=own(value);assert(Object.keys(v).length===names.length&&names.every(k=>Object.hasOwn(v,k)),'Exact promotion consent fields required.');return v;}
function copy(value,optional=false){
 let nodes=0;const ancestors=new Set();const visit=(v,depth=0)=>{
  assert(++nodes<=4096&&depth<16,'Bounded promotion consent data required.');
  if(v===null||typeof v==='boolean'||optional&&v===undefined)return v;
  if(typeof v==='string'){assert(v.length<=16384,'Bounded promotion consent string required.');return v;}
  if(typeof v==='number'){assert(Number.isFinite(v),'Finite promotion consent number required.');return v;}
  assert(v&&typeof v==='object'&&!ancestors.has(v),'Acyclic plain promotion consent data required.');ancestors.add(v);let result;
  if(Array.isArray(v)){
   const d=Object.getOwnPropertyDescriptors(v),length=d.length.value;assert(length<=200&&Reflect.ownKeys(d).length===length+1,'Dense bounded promotion consent array required.');
   result=Array.from({length},(_,n)=>{assert(d[n]?.enumerable&&Object.hasOwn(d[n],'value'),'Promotion consent array accessors refused.');return visit(d[n].value,depth+1);});
  }else result=Object.fromEntries(Object.entries(own(v)).map(([k,item])=>[k,visit(item,depth+1)]));
  ancestors.delete(v);return result;
 };const out=visit(value);assert(Buffer.byteLength(JSON.stringify(out))<=32768,'Promotion consent byte bound exceeded.');return out;
}
function freeze(value){if(value&&typeof value==='object'){Object.values(value).forEach(freeze);Object.freeze(value);}return value;}
function key(value){assert(typeof value==='string'&&String(new PublicKey(value))===value&&value!==String(PublicKey.default),'Canonical promotion consent public key required.');return value;}
function bindingOf(value){
 const b=exact(value,bindingFields);assert(typeof b.generationId==='string'&&/^[A-Za-z0-9_-]{1,96}$/.test(b.generationId)&&b.genesisHash===SOLANA_GENESIS.devnet,'Captured Devnet promotion consent binding required.');
 for(const name of ['generationIdentityDigest','programDataSha256'])assert(hex(b[name]),'Captured promotion consent binding digest required.');key(b.programId);key(b.authority);return b;
}
function signature(value){assert(typeof value==='string'&&value.length>=64&&value.length<=88,'Bounded promotion signature required.');const bytes=bs58.decode(value);assert(bytes.length===64&&bs58.encode(bytes)===value,'Canonical promotion signature required.');return bytes;}
function nativeArray(value,maximum){
 assert(Array.isArray(value)&&Object.getPrototypeOf(value)===Array.prototype,'Decoded native dense data array required.');
 const d=Object.getOwnPropertyDescriptors(value),length=d.length?.value;
 assert(Number.isSafeInteger(length)&&length>=0&&length<=maximum&&Reflect.ownKeys(d).length===length+1,'Bounded decoded native array required.');
 return Array.from({length},(_,n)=>{assert(d[n]?.enumerable&&Object.hasOwn(d[n],'value'),'Decoded native array element accessors refused.');return d[n].value;});
}
function nativeBytes(value,maximum){
 let items;if(Array.isArray(value))items=nativeArray(value,maximum);
 else{
  assert(value instanceof Uint8Array&&[Uint8Array.prototype,Buffer.prototype].includes(Object.getPrototypeOf(value)),'Decoded native byte data required.');
  const d=Object.getOwnPropertyDescriptors(value),names=Reflect.ownKeys(d);assert(names.length<=maximum,'Bounded native byte data required.');
  items=names.map((name,n)=>{assert(name===String(n)&&d[name].enumerable&&Object.hasOwn(d[name],'value'),'Native byte data shadows/accessors refused.');return d[name].value;});
 }
 assert(items.every(n=>Number.isInteger(n)&&n>=0&&n<=255),'Native byte data outside u8 range.');return Uint8Array.from(items);
}
function nativeKey(value){
 assert(value instanceof PublicKey&&Object.getPrototypeOf(value)===PublicKey.prototype,'Decoded native PublicKey required.');
 const d=Object.getOwnPropertyDescriptors(value);assert(Reflect.ownKeys(d).length===1&&d._bn?.enumerable&&Object.hasOwn(d._bn,'value'),'Native PublicKey data/method shadows refused.');
 // PublicKey's SDK-owned integer implementation remains trusted. No caller
 // methods or getters on the PublicKey wrapper are consulted during copying.
 return new PublicKey(PublicKey.prototype.toBytes.call(value));
}
function nativeOriginal(value,terms){
 const tx=own(value),native=own(tx.transaction),meta=own(tx.meta),message=native.message;
 assert(meta.err===null&&Number.isSafeInteger(tx.slot)&&tx.slot>0&&message instanceof MessageV0&&Object.getPrototypeOf(message)===MessageV0.prototype&&!Object.hasOwn(message,'serialize'),'Decoded successful native v0 promotion original required.');
 const d=Object.getOwnPropertyDescriptors(message),names=['header','staticAccountKeys','recentBlockhash','compiledInstructions','addressTableLookups'];
 assert(Reflect.ownKeys(d).length===names.length&&names.every(k=>d[k]?.enumerable&&Object.hasOwn(d[k],'value')),'Decoded native message data fields/accessors differ.');
 const header=exact(d.header.value,['numRequiredSignatures','numReadonlySignedAccounts','numReadonlyUnsignedAccounts']);
 const keys=nativeArray(d.staticAccountKeys.value,256).map(nativeKey);
 const instructions=nativeArray(d.compiledInstructions.value,256).map(value=>{
  const ix=exact(value,['programIdIndex','accountKeyIndexes','data']);assert(Number.isInteger(ix.programIdIndex)&&ix.programIdIndex>=0&&ix.programIdIndex<=255,'Decoded native instruction index required.');
  return{programIdIndex:ix.programIdIndex,accountKeyIndexes:Array.from(nativeBytes(ix.accountKeyIndexes,256)),data:nativeBytes(ix.data,1232)};
 });
 const lookups=nativeArray(d.addressTableLookups.value,256).map(value=>{
  const lookup=exact(value,['accountKey','writableIndexes','readonlyIndexes']);return{accountKey:nativeKey(lookup.accountKey),writableIndexes:Array.from(nativeBytes(lookup.writableIndexes,256)),readonlyIndexes:Array.from(nativeBytes(lookup.readonlyIndexes,256))};
 });
 assert(typeof d.recentBlockhash.value==='string'&&d.recentBlockhash.value.length<=44,'Decoded native blockhash data required.');
 const safeMessage=new MessageV0({header,staticAccountKeys:keys,recentBlockhash:d.recentBlockhash.value,compiledInstructions:instructions,addressTableLookups:lookups});
 assert(header.numRequiredSignatures===2&&keys.length>=2
  &&String(keys[0])===terms.creatorWallet&&String(keys[1])===terms.mint,'Exact native creator and mint signers required.');
 const signatures=copy(native.signatures);assert(Array.isArray(signatures)&&signatures.length===2,'Exact two native promotion signatures required.');
 const bytes=Buffer.from(safeMessage.serialize()),signed=signatures.map(signature);
 signed.forEach((sig,n)=>assert(nacl.sign.detached.verify(bytes,sig,keys[n].toBytes()),'Native promotion signature differs from original message.'));
 const wire=new VersionedTransaction(safeMessage);wire.signatures=signed;const raw=Buffer.from(wire.serialize());assert(raw.length<=1232,'Native promotion packet exceeds bound.');
 return{signature:signatures[0],messageHash:hash(bytes),wireHash:hash(raw)};
}

export function verifyPromotionPolicyConsent(options){
 const input=exact(options,['policyConsent','record','transaction','binding']),p=exact(copy(input.policyConsent),fields),expected=bindingOf(copy(input.binding)),record=copy(input.record,true),binding=bindingOf(p.binding);
 assert(p.version===1&&p.kind==='paid-promotion-launch-policy-consent'&&same(binding,expected),'Public promotion consent captured binding differs.');
 for(const name of ['walletPreparationId','consentId','reviewHash','launchPolicyHash','messageHash','wireHash'])assert(hex(p[name]),'Exact promotion consent reference digest required.');
 assert(p.consentId===allocationAuditHash({kind:'promotion-v3-launch-consent',walletPreparationId:p.walletPreparationId}),'Deterministic promotion consent slot differs.');
 const terms=canonicalLaunchPolicy(record),statement=launchPolicyStatement(record);
 assert(terms.cluster==='devnet'&&terms.promotion&&['pro','premier'].includes(terms.promotion.tier)&&!terms.promotion.burnSignature&&terms.solClaimPercent===0&&!terms.xUserId&&terms.developerLockSeconds===undefined
  &&same(terms.marketingAgency?.selectedAgents,newLaunchAgencySelection({promotion:true}))&&terms.feeRouterProgramId===binding.programId&&terms.feeRouterInitialAuthority===binding.authority,'Dedicated paid promotion policy differs from captured deployment.');
 assert(p.launchPolicyHash===allocationAuditHash(terms)&&p.policyStatement===statement&&record.policyStatement===statement&&record.policySignature===p.policySignature,'Exact original creator policy statement/signature required.');
 const detached=signature(p.policySignature);assert(nacl.sign.detached.verify(new TextEncoder().encode(statement),detached,new PublicKey(terms.creatorWallet).toBytes()),'Original creator detached policy signature differs.');
 const native=nativeOriginal(input.transaction,terms);assert(native.signature===p.signature&&terms.transaction===p.signature&&['messageHash','wireHash'].every(k=>p[k]===native[k]),'Public consent differs from native original message/wire/signature.');
 const created=Date.parse(p.createdAt);assert(typeof p.createdAt==='string'&&Number.isSafeInteger(created)&&created>0&&new Date(created).toISOString()===p.createdAt
  &&Number.isSafeInteger(p.reviewExpiresAt)&&p.reviewExpiresAt>created,'Historical promotion consent commit/review bounds differ.');
 return freeze(p);
}

export function formatPromotionPolicyConsent(options){
 const input=exact(options,['consent','record','transaction','binding']),consent=exact(copy(input.consent),privateFields),record=copy(input.record,true);
 assert(consent.version===1&&consent.kind==='promotion-v3-launch-consent'&&consent.mint===record.mint&&consent.creator===record.creatorWallet,'Original private consent projection identity differs.');
 const projection={version:1,kind:'paid-promotion-launch-policy-consent',binding:consent.binding,walletPreparationId:consent.walletPreparationId,consentId:consent.preparationId,
  ...Object.fromEntries(['reviewHash','launchPolicyHash','messageHash','wireHash','signature','policyStatement','policySignature','createdAt','reviewExpiresAt'].map(k=>[k,consent[k]]))};
 return verifyPromotionPolicyConsent({policyConsent:projection,record,transaction:input.transaction,binding:input.binding});
}
