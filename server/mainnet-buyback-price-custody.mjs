import assert from 'node:assert/strict';import {constants} from 'node:fs';import {open,realpath} from 'node:fs/promises';import {isAbsolute,resolve} from 'node:path';
import {Keypair,PublicKey,VersionedTransaction} from '@solana/web3.js';import nacl from 'tweetnacl';
import {decodeBuybackRequest} from './price-signer-review.mjs';import {mainnetBuybackDigest} from './mainnet-buyback-price-admission.mjs';
// Purpose-built buyback role only: the existing conversion custody decoder is
// intentionally not broadened to authorize a second instruction family.
export function createMainnetBuybackPriceCustody({keyFile,reference,publicKey,programId,contextHash}){
 assert(isAbsolute(keyFile)&&resolve(keyFile)===keyFile&&typeof reference==='string'&&/^[a-f0-9]{64}$/.test(contextHash));publicKey=new PublicKey(publicKey).toBase58();programId=new PublicKey(programId).toBase58();
 let pending,secret,closed=false;
 async function load(){let file,raw,decoded,key;try{
  assert(process.platform==='linux'&&Number.isInteger(constants.O_NOFOLLOW),'Linux file custody required.');assert.equal(await realpath(keyFile),keyFile);file=await open(keyFile,constants.O_RDONLY|constants.O_NOFOLLOW);const stat=await file.stat();
  assert(stat.isFile()&&stat.nlink===1&&stat.uid===process.geteuid()&&(stat.mode&0o777)===0o400&&stat.size>0&&stat.size<=512);
  raw=Buffer.alloc(513);const{bytesRead}=await file.read(raw,0,raw.length,0);assert.equal(bytesRead,stat.size);decoded=JSON.parse(raw.subarray(0,bytesRead).toString('utf8'));assert(Array.isArray(decoded)&&decoded.length===64&&decoded.every(v=>Number.isInteger(v)&&v>=0&&v<=255));
  key=Keypair.fromSecretKey(Uint8Array.from(decoded));assert.equal(String(key.publicKey),publicKey);assert(!closed);secret=Uint8Array.from(key.secretKey);
  return Object.freeze({publicKey,async signMessage(args){
   assert(!closed&&secret&&args?.role==='price-attestation'&&args.version===0&&args.contextHash===contextHash&&args.signal instanceof AbortSignal&&!args.signal.aborted&&Number.isSafeInteger(args.deadlineAt)&&Date.now()<args.deadlineAt);
   const wire=Buffer.from(args.transactionBase64,'base64');assert(wire.length<=1232&&wire.toString('base64')===args.transactionBase64);const tx=VersionedTransaction.deserialize(wire),message=Buffer.from(tx.message.serialize());
   assert(tx.message.version===0&&tx.message.header.numRequiredSignatures===2&&tx.signatures.every(sig=>sig.every(v=>v===0))&&String(tx.message.staticAccountKeys[1])===publicKey&&!tx.message.staticAccountKeys[0].equals(tx.message.staticAccountKeys[1]));
   assert(message.equals(Buffer.from(args.message))&&mainnetBuybackDigest(message)===args.messageHash);const ix=tx.message.compiledInstructions.at(-1);assert(String(tx.message.staticAccountKeys[ix.programIdIndex])===programId&&decodeBuybackRequest(Buffer.from(ix.data)).configured);
   return nacl.sign.detached(message,secret);
  }});
 }catch{throw Error('Mainnet buyback price custody is unavailable or incompatible.');}finally{raw?.fill(0);decoded?.fill?.(0);key?.secretKey.fill(0);await file?.close();}}
 const resolver=async(requested,expected)=>{assert(!closed&&requested===reference&&expected?.role==='price-attestation'&&expected.publicKey===publicKey&&expected.contextHash===contextHash);pending??=load();return pending;};
 resolver.close=async()=>{closed=true;try{await pending;}catch{}secret?.fill(0);secret=undefined;};return resolver;
}
