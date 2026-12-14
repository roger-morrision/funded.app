import assert from 'node:assert/strict';
import {Keypair,TransactionMessage,VersionedTransaction,SystemProgram} from '@solana/web3.js';
import nacl from 'tweetnacl';
import bs58 from 'bs58';
import {createHash} from 'node:crypto';
export function generationBoundaryFixture(){
 const keys=Object.fromEntries(['authority','mint','program','wallet','eligible'].map((v,n)=>[v,Keypair.fromSeed(new Uint8Array(32).fill(n+31))]));
 const mint=String(keys.mint.publicKey),programId=String(keys.program.publicKey),approvedHash='a'.repeat(64),state={},effects={writes:0,prepare:0,sign:0,send:0,post:0};
 const store={read:async()=>structuredClone(state),update:async fn=>{effects.writes++;return fn(state);},transaction:async fn=>{effects.writes++;return fn(state);}};
 const authority={publicKey:keys.authority.publicKey,remoteSign:async()=>{effects.sign++;assert.fail('UNEXPECTED_SIGN');}};
 const generation={financialAdmission:true,requireSource:()=>({allowed:true}),assertCurrent:()=>true};
 const connection={getGenesisHash:async()=> 'EtWTRABZaYq6iMfeYKouRu166VU2xqa1wcaWoxPkrZBG',sendRawTransaction:async()=>{effects.send++;assert.fail('UNEXPECTED_SEND');}};
 const prepare=async()=>{effects.prepare++;assert.fail('UNEXPECTED_PREPARE');},prove=async()=>null;
 return{keys,mint,programId,approvedHash,state,effects,store,authority,generation,connection,prepare,prove};
}
export function deferredBoundarySigningFixture(){
 const f=generationBoundaryFixture();let entered,release,clock=1000000;
 const started=new Promise(r=>entered=r),gate=new Promise(r=>release=r);
 f.authority.remoteSign=async bytes=>{f.effects.sign++;entered();await gate;return nacl.sign.detached(bytes,f.keys.authority.secretKey);};
 f.connection={...f.connection,getBalance:async()=>10000000000,getBalanceAndContext:async()=>({context:{slot:1000},value:10000000000}),getFeeForMessage:async()=>({value:5000}),isBlockhashValid:async()=>({value:true}),getBlockHeight:async()=>1,getSignatureStatuses:async()=>({value:[null]})};
 f.prepare=async()=>{f.effects.prepare++;return{transaction:new VersionedTransaction(new TransactionMessage({payerKey:f.authority.publicKey,recentBlockhash:String(f.keys.program.publicKey),instructions:[SystemProgram.transfer({fromPubkey:f.authority.publicKey,toPubkey:f.keys.wallet.publicKey,lamports:0})]}).compileToV0Message()),lastValidBlockHeight:500,rentLamports:0,estimatedRentLamports:'0'};};
 return{...f,generation:undefined,started,release,now:()=>clock,advance:()=>clock+=1000000};
}
export function selectUnavailableGeneration(t){
 const values={SOLANA_CLUSTER:'devnet',VITE_SOLANA_CLUSTER:'devnet',FUNDED_DEVNET_GENERATION_POLICY_FILE:'/not-a-grant/policy.json',FUNDED_DEVNET_GENERATION_POLICY_SHA256:'a'.repeat(64)},prior=Object.fromEntries(Object.keys(values).map(k=>[k,process.env[k]]));
 Object.assign(process.env,values);t.after(()=>{for(const[k,v]of Object.entries(prior)){if(v===undefined)delete process.env[k];else process.env[k]=v;}});
}
export function nativeCryptoBoundaryOriginal(row){
 const bytes=Buffer.from(row.signedTransaction,'base64'),tx=VersionedTransaction.deserialize(bytes),message=tx.message.serialize();
 assert.equal(bytes.toString('base64'),row.signedTransaction);assert.equal(bytes.length,217);assert.equal(tx.message.header.numRequiredSignatures,1);
 assert(nacl.sign.detached.verify(message,tx.signatures[0],tx.message.staticAccountKeys[0].toBytes()));assert.equal(bs58.encode(tx.signatures[0]),row.signature);
 assert.equal(Buffer.from(message).toString('base64'),row.unsignedMessageBase64);assert.equal(tx.message.recentBlockhash,row.blockhash);
 return createHash('sha256').update(bytes).digest('hex');
}
export function archivalExpiryBoundaryFixture(){
 const f=deferredBoundarySigningFixture();f.release();let expired=false;
 f.connection.isBlockhashValid=async()=>({context:{slot:1000},value:!expired});f.connection.getBlockHeight=async()=>expired?1000:1;
 f.connection.getTransaction=async()=>null;f.connection.getAccountInfoAndContext=async()=>({context:{slot:1001},value:null});
 f.connection.sendRawTransaction=async wire=>{f.effects.send++;return bs58.encode(VersionedTransaction.deserialize(wire).signatures[0]);};
 const prepare=f.prepare;f.prepare=async()=>({...await prepare(),evidence:{kind:'synthetic-archival-proof-v1',feeLamports:'5000',rentLamports:'0'}});
 return{...f,expire:()=>expired=true};
}
