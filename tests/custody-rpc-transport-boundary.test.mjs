import test from 'node:test';
import assert from 'node:assert/strict';
import {createServer} from 'node:http';
import {once} from 'node:events';
import {WebSocket,WebSocketServer} from 'ws';
import {createSolanaRpcProxy} from '../server/rpc-proxy.mjs';
import {installRpcWebsocketProxy} from '../server/rpc-websocket-proxy.mjs';
import {createProcessLifecycle} from '../server/process-lifecycle.mjs';
import {startAppListener} from '../server/listener.mjs';
import {EventEmitter} from 'node:events';
import {createConnection} from 'node:net';
import {AddressLookupTableAccount,AddressLookupTableProgram,Keypair,SystemProgram,TransactionMessage,VersionedTransaction} from '@solana/web3.js';

function httpFixture(env,{onRate=()=>{}}={}){
 let calls=0,response;const lifecycle=createProcessLifecycle(),proxy=createSolanaRpcProxy({env,lifecycle,store:{async chargeRpcRate(){calls++;await onRate();return true;}},solanaRpcUrl:'http://unused.invalid',body:async req=>req.payload,authorized:()=>true,clientKey:()=>'',rpcMethods:new Set(['sendTransaction','simulateTransaction','requestAirdrop','getBalance']),json:(_res,status,value)=>response={status,value},fetch:async(_url,options)=>{calls++;return{ok:true,status:200,json:async()=>({jsonrpc:'2.0',id:1,result:JSON.parse(options.body).method==='sendTransaction'?'signature':42})};}});
 return{async call(method){response=undefined;await lifecycle.runRoot({group:'http',name:'request'},()=>proxy.proxySolanaRpc({headers:{},url:'/api/solana/rpc',payload:{jsonrpc:'2.0',id:1,method,params:['AA==']}},{}));return response;},calls:()=>calls};
}
test('selected HTTP RPC refuses unsupported full-wire and airdrop paths before rate storage or upstream access',async()=>{
 for(const env of [{FUNDED_DEVNET_GENERATION_CUSTODY_API:'true'},{FUNDED_DEVNET_GENERATION_POLICY_FILE:''}])for(const method of ['sendTransaction','simulateTransaction','requestAirdrop']){
  const f=httpFixture(env),reply=await f.call(method);assert.equal(reply.status,403);assert.match(reply.value.error.message,/custody|generation/i);assert.equal(f.calls(),0);
 }
});
test('selected HTTP RPC retains ordinary account balance reads',async()=>{
 const f=httpFixture({FUNDED_DEVNET_GENERATION_CUSTODY_API:'true'}),reply=await f.call('getBalance');assert.equal(reply.status,200);assert.equal(reply.value.result,42);assert.equal(f.calls(),2);
});
test('inactive HTTP transport retains ordinary caller-signed submission',async()=>{
 const f=httpFixture({}),reply=await f.call('sendTransaction');assert.equal(reply.status,200);assert.equal(reply.value.result,'signature');assert.equal(f.calls(),3);
});
test('HTTP RPC rechecks selection changed during asynchronous rate admission',async()=>{
 for(const method of ['sendTransaction','simulateTransaction','requestAirdrop']){
  const env={},f=httpFixture(env,{onRate(){env.FUNDED_DEVNET_GENERATION_CUSTODY_API='true';}}),reply=await f.call(method);
  assert.equal(reply.status,403,method);assert.match(reply.value.error.message,/custody|generation/i);assert.equal(f.calls(),method==='simulateTransaction'?1:2,method);
 }
});
test('HTTP RPC rechecks selection changed during finalized submission-policy lookup',async()=>{
 const env={FUNDED_MAINNET_NON_PROGRAM_WRITES:'true'},lifecycle=createProcessLifecycle(),payer=Keypair.fromSeed(new Uint8Array(32).fill(71)),recipient=Keypair.fromSeed(new Uint8Array(32).fill(72)).publicKey,tableKey=Keypair.fromSeed(new Uint8Array(32).fill(73)).publicKey;
 const table=new AddressLookupTableAccount({key:tableKey,state:{deactivationSlot:2n**64n-1n,lastExtendedSlot:1,lastExtendedSlotStartIndex:0,addresses:[recipient]}}),transaction=new VersionedTransaction(new TransactionMessage({payerKey:payer.publicKey,recentBlockhash:String(tableKey),instructions:[SystemProgram.transfer({fromPubkey:payer.publicKey,toPubkey:recipient,lamports:1})]}).compileToV0Message([table]));transaction.sign([payer]);
 const request={jsonrpc:'2.0',id:9,method:'sendTransaction',params:[Buffer.from(transaction.serialize()).toString('base64'),{encoding:'base64'}]},data=Buffer.alloc(88);data.writeUInt32LE(1);data.writeBigUInt64LE(2n**64n-1n,4);data.writeBigUInt64LE(1n,12);recipient.toBuffer().copy(data,56);
 let lookups=0,sends=0;const proxy=createSolanaRpcProxy({env,lifecycle,solanaCluster:'mainnet-beta',store:{chargeRpcRate:async()=>true},solanaRpcUrl:'http://unused.invalid',body:async()=>request,authorized:()=>true,clientKey:()=>'',rpcMethods:new Set(['sendTransaction']),json:(_res,status,value)=>({status,value}),fetch:async(_url,options)=>{
  const submitted=JSON.parse(options.body);if(submitted.method!=='getMultipleAccounts'){sends++;return{ok:true,status:200,json:async()=>({jsonrpc:'2.0',id:9,result:'signature'})};}
  lookups++;assert.deepEqual(submitted.params[0],[String(tableKey)]);return{ok:true,status:200,async json(){env.FUNDED_DEVNET_GENERATION_CUSTODY_API='true';return{jsonrpc:'2.0',id:submitted.id,result:{context:{slot:10},value:[{owner:String(AddressLookupTableProgram.programId),executable:false,data:[data.toString('base64'),'base64']}]}};}};
 }});
 const reply=await lifecycle.runRoot({group:'http',name:'request'},()=>proxy.proxySolanaRpc({headers:{},url:'/api/solana/rpc'},{}));assert.equal(reply.status,403);assert.match(reply.value.error.message,/custody|generation/i);assert.equal(lookups,1);assert.equal(sends,0);assert.deepEqual(lifecycle.stats().failed,[]);
});
test('selected WebSocket proxy refuses arbitrary RPC while retaining read subscriptions', {timeout:5000},async t=>{
 const upstream=createServer(),remote=new WebSocketServer({server:upstream}),proxy=createServer(),lifecycle=createProcessLifecycle();
 upstream.listen(0,'127.0.0.1');await once(upstream,'listening');const connected=once(remote,'connection');
 const close=installRpcWebsocketProxy(proxy,{upstreamUrl:`ws://127.0.0.1:${upstream.address().port}`,allowedOrigin:'http://fixture.local',env:{FUNDED_DEVNET_GENERATION_CUSTODY_API:'true'},lifecycle});
 proxy.listen(0,'127.0.0.1');await once(proxy,'listening');const client=new WebSocket(`ws://127.0.0.1:${proxy.address().port}/api/solana/ws`,{origin:'http://fixture.local'});
 t.after(async()=>{close();client.terminate();for(const peer of remote.clients)peer.terminate();await close.closeTransports();proxy.close();remote.close();upstream.close();});
 await once(client,'open');const [peer]=await connected,forwarded=[];peer.on('message',bytes=>{const request=JSON.parse(bytes);forwarded.push(request.method);peer.send(JSON.stringify({jsonrpc:'2.0',id:request.id,result:99}));});
 let response=once(client,'message');client.send(JSON.stringify({jsonrpc:'2.0',id:1,method:'sendTransaction',params:['AA==']}));const refused=JSON.parse((await response)[0]);assert.equal(refused.error?.code,-32600);assert.deepEqual(forwarded,[]);
 response=once(client,'message');client.send(JSON.stringify({jsonrpc:'2.0',id:2,method:'accountSubscribe',params:['address']}));assert.equal(JSON.parse((await response)[0]).result,99);assert.deepEqual(forwarded,['accountSubscribe']);await close.drainFinancial();assert.deepEqual(lifecycle.stats().failed,[]);
});
test('selected listener refuses CONNECT while retaining ordinary HTTP reads', {timeout:5000},async t=>{
 const server=await startAppListener({standalone:true,port:0,host:'127.0.0.1',solanaRpcUrl:'',env:{FUNDED_LIVE_DATA:'false',FUNDED_DEVNET_GENERATION_CUSTODY_API:'true'},signals:new EventEmitter(),lifecycle:createProcessLifecycle(),handle:(_req,res)=>res.end('read-ok')});
 t.after(()=>new Promise(resolve=>{server.closeAllConnections();server.close(resolve);}));
 const socket=createConnection({host:'127.0.0.1',port:server.address().port});t.after(()=>socket.destroy());await once(socket,'connect');const reply=once(socket,'data');socket.write('CONNECT example.invalid:443 HTTP/1.1\r\nHost: example.invalid\r\n\r\n');assert.match((await reply)[0].toString(),/^HTTP\/1.1 (?:403|503)/);
 assert.equal(await(await fetch(`http://127.0.0.1:${server.address().port}/read`)).text(),'read-ok');
});
