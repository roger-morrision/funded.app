// Actual fixed entry dependencies and SDK HTTP transport; local synthetic RPC.
import test from 'node:test';
import assert from 'node:assert/strict';
import {createServer} from 'node:http';
import {once} from 'node:events';
import {access} from 'node:fs/promises';
import {join} from 'node:path';
import {spawn} from 'node:child_process';
import {devnetCustodyFixture} from '../helpers/devnet-isolation-fixture.mjs';
import {initializeCustodyResidentRuntime} from '../../server/custody-resident-bootstrap.mjs';
import {requireDevnetGenerationCustodyResident} from '../../server/devnet-generation-custody.mjs';
import {requirePostgresStoreIdentity,requireOwnedCustodyHistoryReader,requireOwnedCustodyReservationRepository} from '../../server/postgres-store.mjs';

test('fixed resident entry composes actual reader FILE SDK connection and private writer without caller factories',async t=>{
 let fixture,rpcFailure;const methods=[];
 const server=createServer((req,res)=>{void (async()=>{
  let raw='';for await(const chunk of req)raw+=chunk;const request=JSON.parse(raw);methods.push(request.method);assert(fixture,'RPC is used only after the actual fixture is provisioned.');
  const account=address=>{const row=fixture.accounts.get(address);return row?{owner:String(row.owner),lamports:row.lamports??2000000,executable:row.executable,data:[Buffer.from(row.data).toString('base64'),'base64'],rentEpoch:0,space:row.data.length}:null;};
  let result;const slot=fixture.clock.slot;
  switch(request.method){
   case 'getGenesisHash':result=fixture.policy.generation.genesisHash;break;
   case 'getSlot':result=slot;break;
   case 'getBlock':assert.equal(request.params[0],fixture.policy.generation.baseline.slot);result={blockhash:fixture.policy.generation.baseline.blockhash,previousBlockhash:fixture.policy.generation.baseline.blockhash,parentSlot:request.params[0]-1,blockTime:1800000000,blockHeight:100,rewards:[]};break;
   case 'getMultipleAccounts':result={context:{slot},value:request.params[0].map(account)};break;
   case 'getAccountInfo':result={context:{slot},value:account(request.params[0])};break;
   default:throw Error('Unexpected SDK RPC method '+request.method);
  }
  res.writeHead(200,{'content-type':'application/json'});res.end(JSON.stringify({jsonrpc:'2.0',id:request.id,result}));
 })().catch(error=>{rpcFailure=error;res.writeHead(500);res.end('Synthetic RPC failure');});});
 server.listen(0,'127.0.0.1');await once(server,'listening');t.after(()=>new Promise(resolve=>server.close(resolve)));
 const rpcUrl=`http://127.0.0.1:${server.address().port}`;fixture=await devnetCustodyFixture(t,{residentRuntimeReferences:{SOLANA_RPC_URL:rpcUrl}});
 const runtime=await initializeCustodyResidentRuntime({env:fixture.residentEnv});t.after(()=>runtime.close());
 const actual=requireDevnetGenerationCustodyResident(runtime.custodyResident);
 assert.notEqual(requirePostgresStoreIdentity(actual.store),requirePostgresStoreIdentity(fixture.writerStore));assert.notEqual(requirePostgresStoreIdentity(actual.appStore),requirePostgresStoreIdentity(fixture.appStore));
 assert(requireOwnedCustodyHistoryReader(actual.appStore));assert(requireOwnedCustodyReservationRepository(actual.store));assert.equal(runtime.custodyResident.publicDescriptor().financialAdmission,false);
 assert(methods.includes('getGenesisHash')&&methods.includes('getMultipleAccounts'));assert(!methods.some(m=>/send|airdrop|simulate/i.test(m)));assert.equal(rpcFailure,undefined);
 const badPath=join(fixture.directory,'must-not-be-created.json'),before=methods.length;
 await assert.rejects(initializeCustodyResidentRuntime({env:{...fixture.residentEnv,AUTOMATIC_REWARD_STORE_PATH:badPath}}),{code:'CUSTODY_RESIDENT_BOOTSTRAP_UNAVAILABLE'});await assert.rejects(access(badPath),{code:'ENOENT'});assert.equal(methods.length,before);
 await runtime.close();assert.throws(()=>requirePostgresStoreIdentity(actual.store));assert.throws(()=>requirePostgresStoreIdentity(actual.appStore));
 const child=spawn(process.execPath,['server/custody-resident-service.mjs'],{env:{...fixture.residentEnv,PATH:process.env.PATH},stdio:['ignore','pipe','pipe']});
 const closed=once(child,'close'),ready=Promise.withResolvers();let output='',errors='',settled=false;
 child.stdout.on('data',bytes=>{output+=bytes.toString();if(output.includes('"event":"custody_resident_listening"'))ready.resolve();});child.stderr.on('data',bytes=>{errors+=bytes.toString();});
 child.once('close',()=>{settled=true;ready.reject(Error('Owned QA resident exited before readiness.'));});
 t.after(async()=>{if(!settled){child.kill('SIGTERM');await closed;}});
 const timer=setTimeout(()=>ready.reject(Error('Owned QA resident startup timed out.')),10000);
 try{await ready.promise;}finally{clearTimeout(timer);}
 const health=await fetch('http://127.0.0.1:8790/health');assert.equal(health.status,200);assert.equal((await health.json()).financialAdmission,false);
 const retired=await fetch('http://127.0.0.1:8790/custody/contributions/sign',{method:'POST',body:'{}'});assert.equal(retired.status,404);await retired.body.cancel();
 child.kill('SIGTERM');const [code,signal]=await closed;assert.equal(code,0,errors);assert.equal(signal,null);assert.match(output,/"event":"custody_resident_stopped","drained":true/);assert.equal(errors,'');
});
