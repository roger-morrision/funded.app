import test from 'node:test';
import assert from 'node:assert/strict';
import {once} from 'node:events';
import {Keypair,TransactionMessage,TransactionInstruction,SystemProgram} from '@solana/web3.js';
import nacl from 'tweetnacl';
import {loadPriceSignerRuntime} from '../server/price-signer-bootstrap.mjs';
import {createPriceSignerServer} from '../server/price-signer-service.mjs';

test('selected price and generation modes refuse legacy price loading and construction before dependency getters',async()=>{
 for(const selection of [{FUNDED_DEVNET_GENERATION_POLICY_FILE:''},{FUNDED_DEVNET_GENERATION_POLICY_SHA256:'label'},{FUNDED_DEVNET_GENERATION_RESIDENT:'false'},{FUNDED_DEVNET_GENERATION_PRICE_RESIDENT:'true'}]){
  let reads=0;const env={...selection};Object.defineProperty(env,'PRICE_SIGNER_KEY_FILE',{enumerable:true,get(){reads++;throw Error('PRIVATE KEY REFERENCE READ');}});
  const options={env};for(const name of ['read','connectionFactory','verifyProgram','keypair','config','review'])Object.defineProperty(options,name,{enumerable:true,get(){reads++;throw Error('DEPENDENCY READ');}});
  await assert.rejects(loadPriceSignerRuntime(options),{code:'DEVNET_GENERATION_LEGACY_PRICE_UNAVAILABLE'});assert.throws(()=>createPriceSignerServer(options),{code:'DEVNET_GENERATION_LEGACY_PRICE_UNAVAILABLE'});assert.equal(reads,0);
 }
});

test('selected process cannot downgrade legacy price signing with an empty caller environment',async()=>{
 const name='FUNDED_DEVNET_GENERATION_PRICE_RESIDENT',prior=process.env[name];try{process.env[name]='true';let reads=0;const options={env:{}};Object.defineProperty(options,'config',{get(){reads++;throw Error('UNOWNED CONFIG');}});await assert.rejects(loadPriceSignerRuntime(options),{code:'DEVNET_GENERATION_LEGACY_PRICE_UNAVAILABLE'});assert.throws(()=>createPriceSignerServer(options),{code:'DEVNET_GENERATION_LEGACY_PRICE_UNAVAILABLE'});assert.equal(reads,0);}finally{if(prior===undefined)delete process.env[name];else process.env[name]=prior;}
});

test('inactive legacy price HTTP retains authentication review reservation and exact cryptographic message signing',async t=>{
 const key=n=>Keypair.fromSeed(new Uint8Array(32).fill(n)),price=key(81),authority=key(82),token='a'.repeat(64),program=String(key(83).publicKey),config={cluster:'devnet',maxDailyLamports:'50000000',programs:[{programId:program,authority:String(authority.publicKey),upgradeAuthority:String(key(84).publicKey),mint:String(key(85).publicKey),pool:String(key(86).publicKey),programDataSha256:'b'.repeat(64),maxOrderLamports:'10000000',allowCurve:false}]},message=new TransactionMessage({payerKey:authority.publicKey,recentBlockhash:String(key(87).publicKey),instructions:[new TransactionInstruction({programId:SystemProgram.programId,keys:[{pubkey:price.publicKey,isSigner:true,isWritable:false}],data:Buffer.alloc(0)})]}).compileToV0Message();let reviewed=0,reserved=0;
 const server=createPriceSignerServer({connection:{},config,keypair:price,token,journal:{async reserve(){reserved++;}},review:async()=>{reviewed++;return{transaction:{message},messageHash:'c'.repeat(64),receipt:'qa-only',slot:100};}});server.listen(0,'127.0.0.1');await once(server,'listening');t.after(()=>new Promise(resolve=>{server.closeAllConnections();server.close(resolve);}));const url=`http://127.0.0.1:${server.address().port}/sign`,body=JSON.stringify({programId:program});let response=await fetch(url,{method:'POST',headers:{'content-type':'application/json'},body});assert.equal(response.status,401);assert.equal(reviewed,0);response=await fetch(url,{method:'POST',headers:{'content-type':'application/json',authorization:`Bearer ${token}`},body});assert.equal(response.status,200);const signature=Buffer.from((await response.json()).signature,'base64');assert(nacl.sign.detached.verify(message.serialize(),signature,price.publicKey.toBytes()));assert.equal(reviewed,1);assert.equal(reserved,1);
});
