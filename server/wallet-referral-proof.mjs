// Cryptographic identity facts only. Redemption and first touch require the
// resident's immutable challenge and one actual private database transaction.
import assert from 'node:assert/strict';
import {createHash,randomBytes} from 'node:crypto';
import {PublicKey} from '@solana/web3.js';
import bs58 from 'bs58';
import nacl from 'tweetnacl';
import {REFERRAL_CODE_PATTERN} from '../referral-program.js';

const channels=new Set(['x','telegram','whatsapp','facebook','linkedin','reddit','social','community','creator','direct']);
const fields=['version','challengeId','kind','origin','cluster','generationId','generationIdentityDigest','createdAt','expiresAt','nonce','code','inviterWallet','source'];
const hash=value=>createHash('sha256').update(JSON.stringify(value)).digest('hex');
function data(value,allowed,required=allowed){
 assert(value&&Object.getPrototypeOf(value)===Object.prototype,'Plain identity data required.');
 const entries=Object.getOwnPropertyDescriptors(value);
 assert(Reflect.ownKeys(entries).every(k=>typeof k==='string'&&allowed.includes(k)&&entries[k].enumerable&&'value' in entries[k]),'Exact identity data fields required.');
 assert(required.every(k=>Object.hasOwn(entries,k)),'Missing identity data fields.');
 return Object.fromEntries(Object.entries(entries).map(([k,d])=>[k,d.value]));
}
function publicKey(value){assert(typeof value==='string'&&new PublicKey(value).toBase58()===value,'Canonical wallet required.');return value;}
function checked(value){
 const c=data(value,fields);
 assert(c.version===3&&c.cluster==='devnet'&&['siws','phantom-connect'].includes(c.kind),'Devnet identity challenge required.');
 assert(typeof c.origin==='string');const u=new URL(c.origin);assert(u.origin===c.origin&&['https:','http:'].includes(u.protocol),'Exact app origin required.');
 assert(typeof c.generationId==='string'&&/^[A-Za-z0-9_-]{1,128}$/.test(c.generationId)&&typeof c.generationIdentityDigest==='string'&&/^[a-f0-9]{64}$/.test(c.generationIdentityDigest),'Generation identity required.');
 assert(typeof c.challengeId==='string'&&/^[A-Za-z0-9_-]{43}$/.test(c.challengeId)&&typeof c.nonce==='string'&&/^[a-f0-9]{48}$/.test(c.nonce),'Opaque identity nonce required.');
 assert(Number.isSafeInteger(c.createdAt)&&c.createdAt>=0&&Number.isSafeInteger(c.expiresAt)&&c.expiresAt===c.createdAt+300000,'Bounded identity lifetime required.');
 assert((c.code===null&&c.inviterWallet===null&&c.source===null)||(typeof c.code==='string'&&REFERRAL_CODE_PATTERN.test(c.code)&&publicKey(c.inviterWallet)&&typeof c.source==='string'&&channels.has(c.source)),'Exact referral relation required.');
 return c;
}
const commitment=c=>hash(fields.map(k=>[k,c[k]]));
export function createWalletReferralChallenge(value){
 const keys=['kind','origin','generationId','generationIdentityDigest','code','inviterWallet','source','createdAt'];
 const input=data(value,keys,keys.filter(k=>k!=='createdAt'));
 const createdAt=input.createdAt??Date.now();
 return Object.freeze(checked({...input,version:3,cluster:'devnet',createdAt,expiresAt:createdAt+300000,challengeId:randomBytes(32).toString('base64url'),nonce:randomBytes(24).toString('hex')}));
}
export function walletReferralSignIn(value){
 const c=checked(value),binding=commitment(c),url=new URL(c.origin);
 const common={challengeId:c.challengeId,kind:c.kind,origin:c.origin,cluster:c.cluster,expiresAt:c.expiresAt};
 if(c.kind==='phantom-connect')return {...common,appUrl:`${c.origin}/?walletAuthNonce=${c.nonce}&walletReferralBinding=${binding}`};
 const relation=c.code===null?'No referral.':`Referral: ${c.code}. Inviter: ${c.inviterWallet}.`;
 return {...common,input:{domain:url.host,uri:`${c.origin}/`,version:'1',chainId:'solana:devnet',statement:`Sign in to ${url.host}. No transaction or network fee.\n${relation}\nReferral commitment: ${binding}`,nonce:c.nonce,issuedAt:new Date(c.createdAt).toISOString(),expirationTime:new Date(c.expiresAt).toISOString()}};
}
function message(i,wallet){return `${i.domain} wants you to sign in with your Solana account:\n${wallet}\n\n${i.statement}\n\nURI: ${i.uri}\nVersion: ${i.version}\nChain ID: ${i.chainId}\nNonce: ${i.nonce}\nIssued At: ${i.issuedAt}\nExpiration Time: ${i.expirationTime}`;}
export function verifyWalletReferralProof({challenge,input,binding,origin,now=Date.now()}){
 try{
  const c=checked(challenge),proof=data(input,['challengeId','kind','wallet','signatureType','signedMessage','signature','session'],['challengeId','kind','wallet']);
  const expected=data(binding,['generationId','generationIdentityDigest']);
  assert(c.generationId===expected.generationId&&c.generationIdentityDigest===expected.generationIdentityDigest&&c.origin===origin,'Identity epoch or origin differs.');
  assert(Number.isSafeInteger(now)&&c.createdAt<=now&&now<c.expiresAt&&proof.kind===c.kind&&proof.challengeId===c.challengeId);
  const wallet=publicKey(proof.wallet),key=new PublicKey(wallet).toBytes(),view=walletReferralSignIn(c);
  assert(wallet!==c.inviterWallet,'Self referral is unavailable.');
  if(c.kind==='siws'){
   assert(proof.signatureType===undefined||proof.signatureType==='ed25519');
   assert(typeof proof.signedMessage==='string'&&proof.signedMessage.length<=8192&&typeof proof.signature==='string'&&proof.signature.length<128);
   const bytes=Buffer.from(proof.signedMessage,'base64');
   assert(bytes.toString('base64')===proof.signedMessage&&bytes.equals(Buffer.from(message(view.input,wallet)))&&nacl.sign.detached.verify(bytes,bs58.decode(proof.signature),key));
  }else{
   assert(typeof proof.session==='string'&&proof.session.length<=8192);
   const opened=nacl.sign.open(bs58.decode(proof.session),key);assert(opened);
   const session=JSON.parse(new TextDecoder('utf-8',{fatal:true}).decode(opened));
   assert(session.app_url===view.appUrl&&session.chain==='solana'&&session.cluster==='devnet'&&Number.isSafeInteger(session.timestamp)&&session.timestamp>=Math.floor(c.createdAt/1000)&&session.timestamp*1000<=now+5000&&session.timestamp*1000<c.expiresAt);
  }
  return Object.freeze({version:3,challengeId:c.challengeId,wallet,code:c.code,inviterWallet:c.inviterWallet,source:c.source,lockedNone:c.code===null,generationId:c.generationId,generationIdentityDigest:c.generationIdentityDigest,walletCommitmentHash:hash([commitment(c),wallet]),financialAdmission:false});
 }catch{return null;}
}
