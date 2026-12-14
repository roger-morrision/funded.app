import {test} from 'node:test';
import assert from 'node:assert/strict';
import {createDevWalletRoutes} from '../server/routes/dev-wallet.mjs';
const selector='FUNDED_DEVNET_GENERATION_POLICY_FILE';
test('selected dev-wallet factory and requests refuse before all dependency getters',async()=>{
 const previous=process.env[selector];process.env[selector]='/selected-fixture';
 try{
  const options={};for(const name of ['devMode','devWalletKeypair','body','respond'])Object.defineProperty(options,name,{get(){throw Error('dependency accessed: '+name);}});
  const handle=createDevWalletRoutes(options);
  for(const [method,path] of [['GET','/api/dev-wallet'],['POST','/api/dev-wallet/sign-transaction'],['POST','/api/dev-wallet/sign-message']]){
   let status,payload;const res={writeHead(code){status=code;},end(value){payload=JSON.parse(value);}};
   await handle({method},res,new URL(path,'http://offline.invalid'));assert.equal(status,503);assert.equal(payload.code,'DEVNET_GENERATION_LEGACY_SIGNER_UNAVAILABLE');
  }
  assert.equal(await handle({method:'GET'},{},new URL('/health','http://offline.invalid')),false);
 }finally{if(previous===undefined)delete process.env[selector];else process.env[selector]=previous;}
});
test('inactive dev-wallet keeps existing GET and unrelated route behavior',async()=>{
 let reads=0;const results=[];const handle=createDevWalletRoutes({devMode:true,devWalletKeypair(){reads++;return{role:'fixture',keypair:{publicKey:{toBase58:()=> 'offline-wallet'}}};},body(){throw Error('unexpected body');},respond(_res,status,value){results.push({status,value});return true;}});
 assert.equal(await handle({method:'GET'},{},new URL('/health','http://offline.invalid')),false);
 assert.equal(reads,0);assert.equal(await handle({method:'GET'},{},new URL('/api/dev-wallet','http://offline.invalid')),true);assert.equal(results[0].status,200);assert.equal(reads,1);
});
import {guardianSender} from '../server/guardian-watch.mjs';
test('selected guardian sender refuses before factory dependency getters',()=>{
 const previous=process.env[selector];process.env[selector]='/selected-fixture';
 try{const options={};for(const name of ['connection','guardian'])Object.defineProperty(options,name,{get(){throw Error('guardian dependency read');}});assert.throws(()=>guardianSender(options),{code:'DEVNET_GENERATION_LEGACY_SIGNER_UNAVAILABLE'});}
 finally{if(previous===undefined)delete process.env[selector];else process.env[selector]=previous;}
});
test('guardian sender rechecks selection after blockhash await before key use',async()=>{
 const previous=process.env[selector];let reads=0;
 try{
  const send=guardianSender({connection:{async getLatestBlockhash(){process.env[selector]='/selected-fixture';return{blockhash:'unused'};}},guardian:{get publicKey(){reads++;throw Error('key accessed');}}});
  await assert.rejects(send([]),{code:'DEVNET_GENERATION_LEGACY_SIGNER_UNAVAILABLE'});assert.equal(reads,0);
 }finally{if(previous===undefined)delete process.env[selector];else process.env[selector]=previous;}
});
import {spawnSync} from 'node:child_process';
import {fileURLToPath} from 'node:url';
test('guardian process selected refusal precedes key-file reads and RPC initialization',()=>{
 const child=spawnSync(process.execPath,[fileURLToPath(new URL('../server/guardian-watch-main.mjs',import.meta.url))],{env:{...process.env,[selector]:'/selected-fixture',FUNDED_GUARDIAN_KEYPAIR_FILE:'this-file-must-never-be-read',SOLANA_RPC_URL:'http://127.0.0.1:1',FUNDED_V3_FEE_ROUTER_PROGRAM_ID:'unused'},encoding:'utf8',timeout:5000});
 assert.equal(child.error,undefined);assert.notEqual(child.status,0);assert.match(child.stderr,/owned resident custody producer/);assert.doesNotMatch(child.stderr,/ENOENT|ECONNREFUSED/);
});
test('inactive dev-wallet handler refuses later selected generation before wallet callback',async()=>{
 const previous=process.env[selector];let reads=0;
 const handle=createDevWalletRoutes({devMode:true,devWalletKeypair(){reads++;throw Error('wallet callback reached');},body(){throw Error('body callback reached');},respond(){throw Error('legacy responder reached');}});
 process.env[selector]='/selected-fixture';
 try{let status;await handle({method:'POST'},{writeHead(code){status=code;},end(){}},new URL('/api/dev-wallet/sign-transaction','http://offline.invalid'));assert.equal(status,503);assert.equal(reads,0);}
 finally{if(previous===undefined)delete process.env[selector];else process.env[selector]=previous;}
});
test('dev-wallet refuses selection that arrives during body await before secret access',async()=>{
 const previous=process.env[selector];let keyReads=0;
 const handle=createDevWalletRoutes({devMode:true,devWalletKeypair(){return{get keypair(){keyReads++;throw Error('secret read');}};},async body(){process.env[selector]='/selected-fixture';return{message:''};},respond(){throw Error('legacy responder reached');}});
 try{let status;await handle({method:'POST'},{writeHead(code){status=code;},end(){}},new URL('/api/dev-wallet/sign-message','http://offline.invalid'));assert.equal(status,503);assert.equal(keyReads,0);}
 finally{if(previous===undefined)delete process.env[selector];else process.env[selector]=previous;}
});
import {Keypair,Transaction,SystemProgram} from '@solana/web3.js';
import bs58 from 'bs58';
test('inactive guardian sender keeps exact signed wire and confirmation behavior offline',async()=>{
 const guardian=Keypair.generate(),recipient=Keypair.generate().publicKey,blockhash=Keypair.generate().publicKey.toBase58();let sends=0,signature;
 const connection={async getLatestBlockhash(commitment){assert.equal(commitment,'confirmed');return{blockhash,lastValidBlockHeight:42};},async sendRawTransaction(wire,options){sends++;const tx=Transaction.from(wire);assert(tx.verifySignatures());assert.equal(tx.feePayer.toBase58(),guardian.publicKey.toBase58());assert.equal(tx.recentBlockhash,blockhash);assert.deepEqual(options,{skipPreflight:false,preflightCommitment:'confirmed'});signature=bs58.encode(tx.signature);return signature;},async confirmTransaction(original,commitment){assert.deepEqual(original,{signature,blockhash,lastValidBlockHeight:42});assert.equal(commitment,'confirmed');return{value:{err:null}};}};
 assert.equal(await guardianSender({connection,guardian})([SystemProgram.transfer({fromPubkey:guardian.publicKey,toPubkey:recipient,lamports:1})]),signature);assert.equal(sends,1);
});
import {executeAgencyJournal} from '../server/agency-execution-journal.mjs';
import {executeDeveloperRelease} from '../server/developer-release-journal.mjs';
import {journalCommunityClose} from '../server/community-close-journal.mjs';
for(const [name,work]of [['agency',executeAgencyJournal],['developer release',executeDeveloperRelease],['community close',journalCommunityClose]]){
 test('selected '+name+' export refuses before option getters',async()=>{
  const previous=process.env[selector];process.env[selector]='/selected-fixture';
  try{const options=new Proxy({},{get(){throw Error('option dependency accessed');}});await assert.rejects(work(options),{code:'DEVNET_GENERATION_LEGACY_SIGNER_UNAVAILABLE'});}
  finally{if(previous===undefined)delete process.env[selector];else process.env[selector]=previous;}
 });
 test(name+' rechecks after genesis await before store or authority reads',async()=>{
  const previous=process.env[selector],mint='11111111111111111111111111111111';let reads=0;
  const options={connection:{async getGenesisHash(){process.env[selector]='/selected-fixture';return 'EtWTRABZaYq6iMfeYKouRu166VU2xqa1wcaWoxPkrZBG';}},key:'agency:'+mint+':0:1',intent:{cluster:'devnet',approvedHash:'a'.repeat(64),mint},record:{mint},approvedHash:'a'.repeat(64),prepare(){throw Error('prepare called');},prove(){throw Error('prove called');},store:{get read(){reads++;throw Error('store read');}},authority:{get publicKey(){reads++;throw Error('authority accessed');}}};
  try{await assert.rejects(work(options),{code:'DEVNET_GENERATION_LEGACY_SIGNER_UNAVAILABLE'});assert.equal(reads,0);}
  finally{if(previous===undefined)delete process.env[selector];else process.env[selector]=previous;}
 });
}
