import test from 'node:test';
import assert from 'node:assert/strict';
import {Keypair} from '@solana/web3.js';
import nacl from 'tweetnacl';
const api=await import('../src/features/shared/devnet-generation-intent.js').catch(error=>{if(error.code==='ERR_MODULE_NOT_FOUND')return {};throw error;});
const descriptor={version:1,cluster:'devnet',generationId:'native-generation-20261214',generationIdentityDigest:'a'.repeat(64),runtimeReleaseDigest:'b'.repeat(64),baselineSlot:100};
const mint=Keypair.fromSeed(new Uint8Array(32).fill(1)),creator=String(Keypair.fromSeed(new Uint8Array(32).fill(2)).publicKey);
const input=()=>({descriptor,mint:String(mint.publicKey),creator,kind:'protected-v3-launch',metadataStatementHash:'c'.repeat(64)});
test('mint intent binds stable epoch creator kind mint and metadata while compatible code release changes preserve statement',()=>{
 assert.equal(typeof api.generationMintIntentStatement,'function');const first=api.generationMintIntentStatement(input());
 assert.equal(api.generationMintIntentStatement({...input(),descriptor:{...descriptor,runtimeReleaseDigest:'d'.repeat(64)}}),first);
 for(const patch of [{creator:String(Keypair.generate().publicKey)},{mint:String(Keypair.generate().publicKey)},{kind:'plain-pair-launch'},{metadataStatementHash:'e'.repeat(64)},{descriptor:{...descriptor,generationIdentityDigest:'f'.repeat(64)}}])assert.notEqual(api.generationMintIntentStatement({...input(),...patch}),first);
 assert.throws(()=>api.generationMintIntentStatement({...input(),descriptor:{...descriptor,cluster:'mainnet-beta'}}));
});
test('local mint possession proof uses only its separate callback and never requests another wallet approval',async()=>{
 assert.equal(typeof api.createGenerationMintIntent,'function');let local=0;
 const proof=await api.createGenerationMintIntent({...input(),signGenerationIntent:async bytes=>{local++;return nacl.sign.detached(bytes,mint.secretKey);},wallet:{signMessage:()=>assert.fail('No extra wallet prompt')}});
 assert.equal(local,1);assert(Object.isFrozen(proof));assert(nacl.sign.detached.verify(new TextEncoder().encode(api.generationMintIntentStatement(input())),Buffer.from(proof.signature,'base64'),mint.publicKey.toBytes()));assert.equal(proof.metadataStatementHash,input().metadataStatementHash);
 await assert.rejects(api.createGenerationMintIntent({...input(),signGenerationIntent:async()=>new Uint8Array(32)}));
});

test('local signing preserves the exact signed epoch kind and metadata through caller mutation',async()=>{
 const request={...input(),descriptor:{...descriptor}};
 let resume,started;
 const signing=new Promise(resolve=>{started=resolve;});
 const pending=api.createGenerationMintIntent({...request,signGenerationIntent:async bytes=>{
  started();await new Promise(resolve=>{resume=resolve;});
  return nacl.sign.detached(bytes,mint.secretKey);
 }});
 await signing;
 request.descriptor.generationId='changed-generation';
 request.descriptor.generationIdentityDigest='e'.repeat(64);
 resume();
 const proof=await pending;
 assert.equal(proof.generationId,'native-generation-20261214');
 assert.equal(proof.generationIdentityDigest,'a'.repeat(64));
 assert(nacl.sign.detached.verify(new TextEncoder().encode(api.generationMintIntentStatement(input())),Buffer.from(proof.signature,'base64'),mint.publicKey.toBytes()));
});

test('local signing callback cannot relabel the launch kind or signed metadata',async()=>{
 const request={...input(),signGenerationIntent:async bytes=>{
  request.kind='plain-pair-launch';request.metadataStatementHash='e'.repeat(64);
  return nacl.sign.detached(bytes,mint.secretKey);
 }};
 const proof=await api.createGenerationMintIntent(request);
 assert.equal(proof.kind,'protected-v3-launch');
 assert.equal(proof.metadataStatementHash,'c'.repeat(64));
 assert(nacl.sign.detached.verify(new TextEncoder().encode(api.generationMintIntentStatement(input())),Buffer.from(proof.signature,'base64'),mint.publicKey.toBytes()));
});
