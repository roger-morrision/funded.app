import test from 'node:test';
import assert from 'node:assert/strict';
import {createServer, request} from 'node:http';
import {connect} from 'node:net';
import {once} from 'node:events';
import {spawn, spawnSync} from 'node:child_process';
import {mkdtemp, rm} from 'node:fs/promises';
import {tmpdir} from 'node:os';
import {join, resolve} from 'node:path';
import {createRpcGateway, RPC_GATEWAY_DEVNET_GENESIS} from '../../server/rpc-gateway.mjs';
import {createRpcGatewayServer, createRpcSignatureServer} from '../../server/rpc-gateway-server.mjs';

const preview={FUNDED_DEVNET_RESET_PREVIEW:'true',SOLANA_CLUSTER:'devnet',VITE_SOLANA_CLUSTER:'devnet',FUNDED_API_ONLY:'true'};
const rpc=(method,id=1,params=[])=>({jsonrpc:'2.0',id,method,params});
const close=server=>new Promise(resolve=>{server.closeAllConnections();server.close(resolve);});
const listen=async server=>{server.listen(0,'127.0.0.1');await once(server,'listening');return server.address().port;};
function http(port,input,path='/'){
 return new Promise((resolve,reject)=>{
  const req=request({hostname:'127.0.0.1',port,path,method:input===undefined?'GET':'POST',headers:{'content-type':'application/json'}},res=>{
   let body='';res.on('data',b=>body+=b);res.on('end',()=>resolve({status:res.statusCode,headers:res.headers,body:body?JSON.parse(body):null}));
  });req.on('error',reject);req.end(input===undefined?undefined:JSON.stringify(input));
 });
}
async function fixture(t,env=preview){
 const effects={provider:[],redis:0};
 const gateway=createRpcGateway({env,cluster:'devnet',minIntervalMs:0,sendIntervalMs:0,blockIntervalMs:0,
  sharedCache:{get:async()=>{effects.redis++;return null;},set:async()=>{effects.redis++;},stats:()=>({enabled:true}),close(){}},
  transport:async input=>{effects.provider.push(input);return{status:200,body:{jsonrpc:'2.0',id:input.id,result:input.method==='getGenesisHash'?RPC_GATEWAY_DEVNET_GENESIS:42}};}});
 assert.equal(await gateway.initialize(),true);
 const server=createRpcGatewayServer({gateway});const port=await listen(server);
 t.after(async()=>{await close(server);gateway.close();});
 return{gateway,port,effects};
}
function noDispatch(f,before){
 assert.equal(f.effects.provider.length,1,'Only initialization may have reached the provider.');
 assert.equal(f.effects.redis,0);assert.deepEqual(f.gateway.stats(),before);
}

test('preview gateway requires literal Devnet/API-only identities and refuses custody before startup',()=>{
 for(const change of [{SOLANA_CLUSTER:'mainnet-beta'},{VITE_SOLANA_CLUSTER:'mainnet-beta'},{FUNDED_API_ONLY:'false'},
  {FUNDED_DEVNET_RESET_PREVIEW:'yes'},{FUNDED_SIGNER_TOKEN_FILE:'/forbidden'},{SOLANA_KEEPER_SECRET_KEY:'/forbidden'}])
  assert.throws(()=>createRpcGateway({env:{...preview,...change},transport:()=>assert.fail('Provider reached.')}),/preview|custody/i);
 assert.throws(()=>createRpcGateway({env:preview,cluster:'mainnet-beta',transport:()=>{}}),/preview|Devnet/i);
});

test('actual preview HTTP and direct gateway refuse mutations simulations and unknown get methods without effects',async t=>{
 const f=await fixture(t),before=f.gateway.stats();
 for(const method of ['sendTransaction','requestAirdrop','simulateTransaction','futureMutation','getFutureMutation']){
  const response=await http(f.port,rpc(method));assert.equal(response.status,403,method);
  assert.equal(response.headers['x-funded-rpc-write-outcome'],'v1-unsent');
  assert.equal((await f.gateway.request(rpc(method))).httpStatus,403,method);
 }
 noDispatch(f,before);
});

test('preview mixed batches refuse every member before reads queue Redis or provider effects',async t=>{
 const f=await fixture(t),before=f.gateway.stats();
 for(const batch of [[rpc('getBalance',1),rpc('sendTransaction',2)],
  [rpc('requestAirdrop',1),rpc('getVersion',2)],
  [rpc('getTransaction',1,['synthetic',{commitment:'finalized'}]),rpc('getUnknownOperation',2)],
  [rpc('getBalance',1),null]]){
  const response=await http(f.port,batch);assert.equal(response.status,403);assert.equal(response.headers['x-funded-rpc-write-outcome'],'v1-unsent');
  noDispatch(f,before);
 }
});

test('preview preserves health genesis known reads and batches of known reads',async t=>{
 const f=await fixture(t);
 assert.equal((await http(f.port,undefined,'/health')).status,200);
 assert.equal((await http(f.port,rpc('getGenesisHash'))).body.result,RPC_GATEWAY_DEVNET_GENESIS);
 const result=await http(f.port,[rpc('getBalance',1),rpc('getVersion',2)]);
 assert.equal(result.status,200);assert.deepEqual(result.body.map(r=>r.result),[42,42]);
 assert.deepEqual(f.effects.provider.map(r=>r.method),['getGenesisHash','getBalance','getVersion']);
});

test('ordinary Devnet gateway submission behavior remains unchanged when reset preview is absent or false',async t=>{
 for(const env of [{SOLANA_CLUSTER:'devnet'},{SOLANA_CLUSTER:'devnet',FUNDED_DEVNET_RESET_PREVIEW:'false'}]){
  const f=await fixture(t,env);assert.equal((await http(f.port,rpc('sendTransaction',1,['synthetic']))).status,200);
  assert.equal(f.effects.provider.at(-1).method,'sendTransaction');
 }
});

test('preview signature listener refuses HTTP and WebSocket upgrades without subscriptions or polls',async t=>{
 const f=await fixture(t),before=f.gateway.stats(),signatures=createRpcSignatureServer({gateway:f.gateway,pollIntervalMs:1});
 const port=await listen(signatures.server);t.after(()=>signatures.close());
 assert.equal((await http(port)).status,503);
 const headers=await new Promise((resolve,reject)=>{
  const socket=connect(port,'127.0.0.1');let data='';socket.setTimeout(2000,()=>socket.destroy(Error('Upgrade refusal timed out.')));
  socket.on('error',reject);socket.on('data',b=>{data+=b;if(data.includes('\r\n\r\n')){socket.destroy();resolve(data);}});
  socket.on('connect',()=>socket.write('GET / HTTP/1.1\r\nHost: localhost\r\nConnection: Upgrade\r\nUpgrade: websocket\r\nSec-WebSocket-Version: 13\r\nSec-WebSocket-Key: dGhlIHNhbXBsZSBub25jZQ==\r\n\r\n'));
 });
 assert.match(headers,/^HTTP\/1.1 503/);await signatures.poll();assert.equal(signatures.subscriptionCount(),0);noDispatch(f,before);
});

const entrypoint=resolve('scripts/run-rpc-gateway.mjs');
function childEnvironment(extra={}){
 return{PATH:process.env.PATH,...(process.env.SystemRoot?{SystemRoot:process.env.SystemRoot}:{}),...preview,...extra};
}
test('actual gateway entrypoint refuses invalid preview or custody configuration before reading credentials',async t=>{
 const directory=await mkdtemp(join(tmpdir(),'funded-gateway-preview-'));t.after(()=>rm(directory,{recursive:true,force:true}));
 for(const change of [{SOLANA_CLUSTER:'mainnet-beta'},{VITE_SOLANA_CLUSTER:'mainnet-beta'},{FUNDED_API_ONLY:'false'},
  {FUNDED_DEVNET_RESET_PREVIEW:'yes'},{FUNDED_SIGNER_TOKEN_FILE:directory}]){
  const result=spawnSync(process.execPath,[entrypoint],{cwd:directory,env:childEnvironment({FUNDED_RPC_UPSTREAM_URL_FILE:directory,...change}),encoding:'utf8',timeout:10000});
  assert.equal(result.status,1);assert.match(result.stderr,/Devnet reset preview/);assert.doesNotMatch(result.stderr,/EISDIR|ENOENT/);
 }
});

test('actual preview entrypoint serves known reads and refuses single mixed and unknown HTTP requests without forwarding',async t=>{
 const calls=[];let child,directory;
 const upstream=createServer(async(req,res)=>{
  let body='';for await(const chunk of req)body+=chunk;const input=JSON.parse(body);calls.push(input.method);
  res.writeHead(200,{'content-type':'application/json'});res.end(JSON.stringify({jsonrpc:'2.0',id:input.id,result:input.method==='getGenesisHash'?RPC_GATEWAY_DEVNET_GENESIS:42}));
 });const upstreamPort=await listen(upstream);
 t.after(async()=>{
  if(child&&child.exitCode===null){const exited=once(child,'exit');child.kill('SIGTERM');await exited;}
  await close(upstream);if(directory)await rm(directory,{recursive:true,force:true});
 });
 const reservation=createServer();const port=await listen(reservation);await close(reservation);
 directory=await mkdtemp(join(tmpdir(),'funded-gateway-entry-'));
 child=spawn(process.execPath,[entrypoint],{cwd:directory,env:childEnvironment({SOLANA_RPC_URL:'',FUNDED_RPC_UPSTREAM_URL:`http://127.0.0.1:${upstreamPort}`,PORT:String(port),WS_PORT:'0'}),stdio:['ignore','pipe','pipe']});
 let output='',errors='';child.stderr.on('data',b=>errors+=b);
 await new Promise((resolve,reject)=>{
  const timeout=setTimeout(()=>reject(Error('Entrypoint readiness timed out: '+errors)),10000);
  child.stdout.on('data',b=>{output+=b;if(output.includes('"ready":true')){clearTimeout(timeout);resolve();}});
  child.once('exit',()=>{clearTimeout(timeout);reject(Error('Entrypoint exited before readiness: '+errors));});
 });
 assert.deepEqual(calls,['getGenesisHash']);
 for(const input of [rpc('sendTransaction'),rpc('requestAirdrop'),rpc('getUnreviewedMethod'),
  [rpc('getBalance',1),rpc('sendTransaction',2)]])assert.equal((await http(port,input)).status,403);
 assert.deepEqual(calls,['getGenesisHash']);assert.equal((await http(port,rpc('getBalance'))).body.result,42);
 assert.deepEqual(calls,['getGenesisHash','getBalance']);assert.equal((await http(port,undefined,'/health')).status,200);
});
