// Factory-private immutable identity history; never a source/signing grant.
import assert from 'node:assert/strict';
import {randomBytes} from 'node:crypto';
import {isDeepStrictEqual as same} from 'node:util';
import {PublicKey} from '@solana/web3.js';
import {REFERRAL_CODE_PATTERN} from '../../referral-program.js';
import {createWalletReferralChallenge,walletReferralSignIn,verifyWalletReferralProof} from '../wallet-referral-proof.mjs';
import {trackProcessOperation} from '../process-lifecycle.mjs';
import {resolveWalletReferralUpline} from '../wallet-referral-upline.mjs';

function exact(value,keys){
 assert(value&&Object.getPrototypeOf(value)===Object.prototype,'Exact wallet identity request required.');
 const descriptors=Object.getOwnPropertyDescriptors(value);
 assert(Reflect.ownKeys(descriptors).length===keys.length&&keys.every(k=>descriptors[k]?.enumerable&&'value' in descriptors[k]),'Exact wallet identity fields required.');
 return Object.fromEntries(keys.map(k=>[k,descriptors[k].value]));
}
function epoch(value){const b=exact(value,['generationId','generationIdentityDigest']);assert(typeof b.generationId==='string'&&/^[A-Za-z0-9_-]{1,128}$/.test(b.generationId)&&typeof b.generationIdentityDigest==='string'&&/^[a-f0-9]{64}$/.test(b.generationIdentityDigest),'Actual generation binding required.');return b;}
function bound(record,binding){assert(record&&same(record.generationBinding,binding),'Sealed identity generation differs.');return record;}
function proofData(value){
 const keys=['challengeId','kind','wallet','signatureType','signedMessage','signature','session'];
 assert(value&&Object.getPrototypeOf(value)===Object.prototype,'Plain signed wallet proof required.');
 const descriptors=Object.getOwnPropertyDescriptors(value);
 assert(Reflect.ownKeys(descriptors).every(k=>typeof k==='string'&&keys.includes(k)&&descriptors[k].enumerable&&'value' in descriptors[k]&&(typeof descriptors[k].value==='string'||descriptors[k].value===undefined)),'Plain signed wallet proof fields required.');
 return Object.fromEntries(Object.entries(descriptors).map(([k,d])=>[k,d.value]));
}

export function createWalletReferralIdentityRepository({pool,ensureReady,assertOwned,assertIsolation}){
 assert(pool&&typeof ensureReady==='function'&&typeof assertOwned==='function'&&typeof assertIsolation==='function','Factory-owned identity repository required.');
 let stopped=false,poisoned=false;const active=new Set(),snapshots=new WeakMap();
 const check=()=>{assert(!stopped&&!poisoned,'Wallet identity ownership unavailable.');assertOwned();};
 function run(work){
  const operation=trackProcessOperation('wallet-referral-identity-sql',()=>transaction(work));active.add(operation);void operation.then(()=>active.delete(operation),()=>active.delete(operation));return operation;
 }
 async function transaction(work){
  check();await ensureReady();check();const client=await pool.connect();let began=false,committing=false;
  const read=async(bucket,key)=>(await client.query('SELECT payload FROM funded_private.sealed_entities WHERE bucket=$1 AND entity_key=$2',[bucket,key])).rows[0]?.payload||null;
  const insert=async(bucket,key,payload)=>client.query('INSERT INTO funded_private.sealed_entities(bucket,entity_key,payload) VALUES($1,$2,$3::jsonb)',[bucket,key,JSON.stringify(payload)]);
  const lookupWallet=async wallet=>{
   const registration=await read('referralWallets',wallet),attribution=await read('referralAttributions',wallet);
   if(!registration&&!attribution)return null;
   assert(registration&&attribution&&typeof registration.code==='string'&&typeof registration.walletCommitmentHash==='string','Complete private first touch required.');
   const codeRecord=await read('referralCodes',registration.code);
   // The initial commitment identifies exactly one original redemption, not a
   // later sign-in or an application-side directory projection. Results stay
   // bounded, and the existing pool enforces its 30-second statement limit.
   const rows=(await client.query("SELECT payload FROM funded_private.sealed_entities WHERE bucket=$1 AND payload->>'wallet'=$2 AND payload->>'walletCommitmentHash'=$3 LIMIT 2",['walletAttributionRedemptions',wallet,registration.walletCommitmentHash])).rows;
   assert(rows.length===1,'Exactly one original referral redemption required.');
   const redemption=rows[0].payload,challenge=await read('walletAttributionChallenges',redemption.challengeId);
   return {registration,attribution,codeRecord,redemption,challenge};
  };
  try{
   check();await assertIsolation(client);check();await client.query('BEGIN');began=true;
   // The shared transaction lock serializes nonce redemption, code issuance
   // and wallet first touch across independent resident processes.
   await client.query("SELECT pg_catalog.pg_advisory_xact_lock(724251982341::bigint)");
   const settings=(await client.query("SELECT current_setting('synchronous_commit') AS sync,current_setting('fsync') AS fsync,current_setting('full_page_writes') AS full")).rows[0];
   assert(settings?.sync==='on'&&settings.fsync==='on'&&settings.full==='on','Durable identity commits required.');
   const now=Number((await client.query('SELECT floor(extract(epoch FROM clock_timestamp())*1000)::text AS now_ms')).rows[0].now_ms);
   const result=await work({read,insert,now,lookupWallet});check();await assertIsolation(client);check();committing=true;await client.query('COMMIT');began=false;return result;
  }catch(error){if(committing)poisoned=true;if(began)await client.query('ROLLBACK').catch(()=>{poisoned=true;});throw error;}finally{client.release();}
 }
 const prepare=async value=>{
  const input=exact(value,['binding','kind','origin','referralCode','referralSource']),binding=epoch(input.binding),code=input.referralCode;
  return run(async({read,insert,now})=>{
  assert(code===null||typeof code==='string'&&REFERRAL_CODE_PATTERN.test(code),'Canonical referral code required.');
  assert(code!==null||input.referralSource===null,'No-referral source must be empty.');
  let inviterWallet=null,source=null;
  if(code!==null){
   const inviter=bound(await read('referralCodes',code),binding);assert(inviter.code===code&&typeof inviter.wallet==='string','Sealed referral directory differs.');
   const wallet=bound(await read('referralWallets',inviter.wallet),binding),first=bound(await read('referralAttributions',inviter.wallet),binding);
   assert(wallet.code===code&&wallet.wallet===inviter.wallet&&first.wallet===inviter.wallet&&first.lock==='first-touch','Sealed inviter first touch required.');
   inviterWallet=inviter.wallet;source=input.referralSource??'direct';
  }
  const challenge=createWalletReferralChallenge({kind:input.kind,origin:input.origin,...binding,code,inviterWallet,source,createdAt:now});
  await insert('walletAttributionChallenges',challenge.challengeId,challenge);return walletReferralSignIn(challenge);
  });
 };
 const redeem=async value=>{
  const args=exact(value,['binding','origin','input']),binding=epoch(args.binding);let input;
  try{input=proofData(args.input);}catch{return null;}
  return run(async({read,insert,now})=>{
  if(!input||typeof input.challengeId!=='string'||!/^[A-Za-z0-9_-]{43}$/.test(input.challengeId))return null;
  const challenge=await read('walletAttributionChallenges',input.challengeId);if(!challenge)return null;
  const facts=verifyWalletReferralProof({challenge,input,binding,origin:args.origin,now});if(!facts||await read('walletAttributionRedemptions',facts.challengeId))return null;
  if(facts.code!==null){const inviter=bound(await read('referralCodes',facts.code),binding);assert(inviter.wallet===facts.inviterWallet&&inviter.code===facts.code,'Sealed inviter relation changed.');}
  const createdAt=new Date(now).toISOString();let registration=await read('referralWallets',facts.wallet),attribution=await read('referralAttributions',facts.wallet);
  if(registration){bound(registration,binding);assert(registration.wallet===facts.wallet&&same(await read('referralCodes',registration.code),registration),'Sealed wallet directory differs.');}
  else{
   let code;do{code=`FND-${randomBytes(6).toString('hex').toUpperCase()}`;}while(await read('referralCodes',code));
   registration={wallet:facts.wallet,code,createdAt,generationBinding:binding,walletCommitmentHash:facts.walletCommitmentHash};
   await insert('referralCodes',code,registration);await insert('referralWallets',facts.wallet,registration);
  }
  if(attribution){bound(attribution,binding);assert(attribution.wallet===facts.wallet&&attribution.lock==='first-touch','Sealed first touch differs.');}
  else{
   attribution={wallet:facts.wallet,inviterWallet:facts.inviterWallet,inviterCode:facts.code,source:facts.source,capturedAt:createdAt,lock:'first-touch',status:'active',lockedNone:facts.lockedNone,generationBinding:binding,walletCommitmentHash:facts.walletCommitmentHash};
   await insert('referralAttributions',facts.wallet,attribution);
  }
  await insert('walletAttributionRedemptions',facts.challengeId,{...facts,redeemedAt:createdAt,proof:input});
  return {wallet:facts.wallet,walletReferral:{registration,attribution},financialAdmission:false};
  });
 };
 const readUpline=async value=>{
  const input=exact(value,['binding','wallet','qualifiedAtMs']),binding=epoch(input.binding),wallet=input.wallet,qualifiedAtMs=input.qualifiedAtMs;
  assert(typeof wallet==='string'&&new PublicKey(wallet).toBase58()===wallet,'Canonical referral wallet required.');
  assert(Number.isSafeInteger(qualifiedAtMs)&&qualifiedAtMs>0,'Exact referral qualification cutoff required.');
  const facts=await run(async({lookupWallet,now})=>{
   assert(qualifiedAtMs<=now,'Referral cutoff cannot be in the future.');
   return resolveWalletReferralUpline({binding,wallet,qualifiedAtMs,lookup:lookupWallet});
  });
  check();const proof=Object.freeze({});snapshots.set(proof,structuredClone(facts));return proof;
 };
 const inspectUpline=proof=>{check();const facts=snapshots.get(proof);assert(facts,'Actual repository-owned referral snapshot required.');return structuredClone(facts);};
 return Object.freeze({prepare,redeem,readUpline,inspectUpline,stop(){stopped=true;},async drain(){while(active.size)await Promise.allSettled([...active]);}});
}
