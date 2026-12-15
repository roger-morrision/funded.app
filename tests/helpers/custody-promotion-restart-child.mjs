// Fresh child only: genuine fixed primary/app bootstraps against retained PG
// and RO FILE/policy, with synthetic read-only JSON-RPC. No caller quote/consent.
import assert from 'node:assert/strict';
import fs from 'node:fs';
import {syncBuiltinESMExports} from 'node:module';
import {createServer} from 'node:http';
import {Connection} from '@solana/web3.js';
import {initializeCustodyResidentRuntime} from '../../server/custody-resident-bootstrap.mjs';
import {requireDevnetGenerationCustodyResident} from '../../server/devnet-generation-custody.mjs';
import {createCustodyResidentService} from '../../server/custody-resident-service.mjs';
import {createPostgresStore,inspectPostgresStoreIdentity} from '../../server/postgres-store.mjs';
import {createAutomaticRewardStore,drainAutomaticRewardTransactions} from '../../server/automatic-reward-store.mjs';
import {loadDevnetGenerationPolicy} from '../../server/devnet-generation-policy.mjs';
import {initializeDevnetGeneration} from '../../server/devnet-generation-admission.mjs';
import {createWalletReferralClient} from '../../server/wallet-referral-client.mjs';
import {createReferralAuth} from '../../server/referral-auth.mjs';
import {createAppCustodyRuntime} from '../../server/app-custody-runtime.mjs';
import {createCustodyResidentClient} from '../../server/custody-resident-client.mjs';
import {readJsonBody} from '../../server/request-body.mjs';
import {WALLET_IDENTITY_ORIGIN} from '../../server/wallet-referral-http-data.mjs';
import {promotionRestartResumeInput} from './custody-promotion-restart-bank.mjs';

assert.equal(process.platform,'linux');assert.equal(process.env.DEVNET_GENERATION_TEST_DB_GO,'disposable-network-none-unix');
const role=process.argv[2];assert(['primary','app'].includes(role)&&process.send,'Owned child role/IPC required.');
let runtime,service,server,reader,route,identity,client,closed=false,authCookie='';
const counters={keyOpen:0,forbiddenHTTP:0,price:0},paths=[],originalOpen=fs.openSync,originalFetch=globalThis.fetch;
const send=value=>process.send?.({role,pid:process.pid,...value});
function safe(error){return String(error?.stack||error).replace(/postgres(?:ql)?:\/\/[^\s"']+/gi,'[redacted-db-url]').replaceAll(authCookie||'\0','[redacted-cookie]').slice(0,8000);}
async function close(){
 if(closed)return;closed=true;
 if(server){server.closeAllConnections();await new Promise(resolve=>server.close(resolve));}
 if(service){service.stop();await service.drain();}
 route?.stop();identity?.stop();client?.stop();await Promise.all([route?.drain(),identity?.drain(),client?.drain()]);
 await drainAutomaticRewardTransactions();await runtime?.close();await reader?.close();
}
const fail=async error=>{await close().catch(()=>{});send({event:'failure',error:safe(error),counters,paths});process.exitCode=1;process.disconnect?.();};
process.once('SIGTERM',()=>{void close().then(()=>{send({event:'stopped',counters,paths});process.disconnect?.();},fail);});
process.once('message',message=>{void(async()=>{
 assert(message?.op==='start'&&message.role===role);authCookie=role==='app'?message.cookie:'';
 const allowed=new Set([new URL(message.rpcUrl).origin]);if(role==='app')allowed.add(new URL(message.env.FUNDED_SIGNER_URL).origin);
 globalThis.fetch=async(url,options)=>{const value=typeof url==='string'?url:url instanceof URL?url.href:url.url;
  if(!allowed.has(new URL(value).origin)){counters.price++;throw Error('No external price/provider fetch after restart.');}return originalFetch(url,options);};
 const authorityFile=message.env.FUNDED_V3_ROUTER_AUTHORITY_SECRET_KEY_FILE;
 fs.openSync=function(...args){if(authorityFile&&args[0]===authorityFile){counters.keyOpen++;throw Error('No authority key open after restart.');}return originalOpen.apply(this,args);};syncBuiltinESMExports();
 if(role==='primary'){
  assert(typeof authorityFile==='string'&&authorityFile.length>0,'A pinned authority reference is required for the restart no-open check.');
  runtime=await initializeCustodyResidentRuntime({env:message.env});service=await createCustodyResidentService({custodyResident:runtime.custodyResident});
  const recoveryPaths=new Set(['/custody/promotion-launch/setup','/custody/inspect-preparation','/custody/recover']);
  server=createServer((req,res)=>{const path=req.url||'';paths.push(path);
   if(req.method!=='POST'||!recoveryPaths.has(path)){counters.forbiddenHTTP++;res.writeHead(503);res.end();return;}
   void service.handle(req,res);
  });
  assert(Number.isInteger(message.port)&&message.port>=1024&&message.port<=65535);
  await new Promise((resolve,reject)=>{server.once('error',reject);server.listen(message.port,'127.0.0.1',resolve);});
  const actual=requireDevnetGenerationCustodyResident(runtime.custodyResident),sql=await inspectPostgresStoreIdentity(actual.store);
  send({event:'ready',databaseServerIdentitySha256:sql.databaseServerIdentitySha256,generationIdentityDigest:actual.generation.publicDescriptor().generationIdentityDigest});
  process.on('message',next=>{if(next?.op==='stop')void close().then(()=>{send({event:'stopped',counters,paths});process.disconnect();},fail);});return;
 }
 const input=promotionRestartResumeInput(message.input);assert.deepEqual(Object.keys(input).sort(),['mint','preparationId']);
 assert(typeof authCookie==='string'&&authCookie.length>0&&typeof message.rewardPath==='string');
 const policy=await loadDevnetGenerationPolicy({env:message.env});reader=createPostgresStore(message.env.DATABASE_URL,{policy,env:message.env});await reader.health();
 const rewardStore=createAutomaticRewardStore(message.rewardPath),connection=new Connection(message.rpcUrl,'finalized'),generation=await initializeDevnetGeneration({policy,env:message.env,store:reader,rewardStore,connection});
 identity=createWalletReferralClient({store:reader,generation});const auth=createReferralAuth(reader,{walletReferralClient:identity,requireWalletReferralIdentity:true});
 route=createAppCustodyRuntime({store:reader,generation,walletReferralClient:identity,referralAuth:auth,body:req=>readJsonBody(req,{maxBytes:8192,timeoutMs:2000}),respond:(res,status,data)=>{res.writeHead(status,{'content-type':'application/json'});res.end(JSON.stringify(data));}});
 server=createServer((req,res)=>{void route.handle(req,res,new URL(req.url,WALLET_IDENTITY_ORIGIN)).then(handled=>{if(!handled){res.writeHead(404);res.end();}},fail);});
 await new Promise((resolve,reject)=>{server.once('error',reject);server.listen(0,'127.0.0.1',resolve);});const endpoint=`http://127.0.0.1:${server.address().port}`;allowed.add(endpoint);
 const response=await fetch(endpoint+'/api/custody/promotion-launch/setup',{method:'POST',headers:{origin:WALLET_IDENTITY_ORIGIN,'content-type':'application/json',cookie:'funded_referral_session='+authCookie},body:JSON.stringify(input)}),setup=await response.json();
 assert.equal(response.status,message.expectedStatus);
 if(response.status===401){await close();send({event:'result',status:401,requestFields:Object.keys(input),counters});process.disconnect();return;}
 assert.equal(response.status,200);assert.equal(setup.mint,input.mint);assert.equal(setup.stage,'native-created-setup-pending');
 client=createCustodyResidentClient({store:reader,generation});
 const retained=await client.inspectPreparation({kind:'reward-vault',inputs:{mint:input.mint}});assert(retained,'An existing vault original is required; no new prepare is allowed.');
 const terminal=await client.recoverPrepared({preparationId:retained.preparationId});assert.equal(terminal.terminalOutcome,'succeeded');
 const source=await generation.inspectSource({source:{kind:'protected-v3-launch',mint:input.mint}}),again=await client.recoverPrepared({preparationId:retained.preparationId});assert.equal(again.signature,terminal.signature);
 assert.equal(Object.hasOwn(await reader.read(),'launchPromotionQuotes'),false);
 assert.deepEqual(counters,{keyOpen:0,forbiddenHTTP:0,price:0});await close();
 send({event:'result',status:200,requestFields:Object.keys(input),setupId:setup.setupId,vaultPreparationId:retained.preparationId,signature:terminal.signature,messageHash:terminal.messageHash,
  sourceHash:source.sourceHash,promotionReceiptHash:source.promotionReceiptHash,counters});process.disconnect();
 })().catch(fail);});
