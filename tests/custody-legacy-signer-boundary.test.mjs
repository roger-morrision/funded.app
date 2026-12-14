import test from 'node:test';
import assert from 'node:assert/strict';
import {createServer} from 'node:http';
import {once} from 'node:events';
import {Keypair,SystemProgram,Transaction} from '@solana/web3.js';
import nacl from 'tweetnacl';
import {createSigner,loadSignerKeys} from '../server/signer-service.mjs';
import {createRemoteSigner} from '../server/remote-signer.mjs';
test('selected generation cannot load legacy keys or construct generic signers before secret and callback getters',()=>{
 for(const selection of [{FUNDED_DEVNET_GENERATION_POLICY_FILE:''},{FUNDED_DEVNET_GENERATION_POLICY_SHA256:'label'},{FUNDED_DEVNET_GENERATION_RESIDENT:'false'},{FUNDED_DEVNET_GENERATION_PRICE_RESIDENT:'true'}]){
  let reads=0;const env={...selection};Object.defineProperty(env,'SOLANA_KEEPER_SECRET_KEY',{get(){reads++;throw Error('Private key touched');}});
  assert.throws(()=>loadSignerKeys(env),/generation|resident/i);
  const local={env};Object.defineProperty(local,'keys',{get(){reads++;throw Error('Local keys touched');}});assert.throws(()=>createSigner(local),/generation|resident/i);
  const remote={env};Object.defineProperty(remote,'fetchImpl',{get(){reads++;throw Error('Remote callback touched');}});assert.throws(()=>createRemoteSigner(remote),/generation|resident/i);assert.equal(reads,0);
 }
 let reads=0;const accessor={};Object.defineProperty(accessor,'FUNDED_DEVNET_GENERATION_PRICE_RESIDENT',{get(){reads++;throw Error('Selector touched');}});
 assert.throws(()=>loadSignerKeys(accessor),/generation|resident/i);assert.equal(reads,0);
});
test('selected process cannot downgrade legacy signing through an empty caller environment',()=>{
 const name='FUNDED_DEVNET_GENERATION_RESIDENT',prior=process.env[name];try{process.env[name]='true';for(const make of [loadSignerKeys,createSigner,createRemoteSigner])assert.throws(()=>make(make===loadSignerKeys?{}:{env:{}}),/generation|resident/i);}finally{if(prior===undefined)delete process.env[name];else process.env[name]=prior;}
});
test('ordinary inactive remote signer still authenticates and returns the exact legacy message signature',async t=>{
 const key=Keypair.fromSeed(new Uint8Array(32).fill(61)),recipient=Keypair.fromSeed(new Uint8Array(32).fill(62)).publicKey,env={FUNDED_SIGNER_TOKEN:'local-test-only-'.repeat(4)},signer=createSigner({env,keys:new Map([['keeper',key]])}),server=createServer((req,res)=>{void signer.handle(req,res);});server.listen(0,'127.0.0.1');await once(server,'listening');t.after(()=>new Promise(resolve=>{server.closeAllConnections();server.close(resolve);}));
 const client=createRemoteSigner({env:{...env,FUNDED_SIGNER_URL:`http://127.0.0.1:${server.address().port}`,FUNDED_SIGNER_KEYS:`keeper=${key.publicKey}`}}),message=new Transaction({feePayer:key.publicKey,recentBlockhash:String(recipient)}).add(SystemProgram.transfer({fromPubkey:key.publicKey,toPubkey:recipient,lamports:1})).serializeMessage();
 const signature=await client.handle('keeper').remoteSign(message,'legacy');assert(nacl.sign.detached.verify(message,signature,key.publicKey.toBytes()));
});
