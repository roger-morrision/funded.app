import test from 'node:test';
import assert from 'node:assert/strict';
import {createServer} from 'node:http';
import {once} from 'node:events';
import {WebSocket,WebSocketServer} from 'ws';
import {installRpcWebsocketProxy} from '../server/rpc-websocket-proxy.mjs';
import {createProcessLifecycle} from '../server/process-lifecycle.mjs';
import {createSolanaRpcProxy} from '../server/rpc-proxy.mjs';
import {createRpcGateway,RPC_GATEWAY_DEVNET_GENESIS} from '../server/rpc-gateway.mjs';
import {createRpcGatewayServer} from '../server/rpc-gateway-server.mjs';
import {createRpcFailoverTransport} from '../server/rpc-failover.mjs';
import {createRotatingRpcTransport} from '../server/rpc-rotation.mjs';

async function fixture(t,{holdUpgrade=false,readOnly=false}={}){
  const upstream=createServer(),remote=new WebSocketServer({noServer:true}),proxy=createServer();
  const lifecycle=createProcessLifecycle();
  let finishUpgrade;
  const requested=once(upstream,'upgrade');
  upstream.on('upgrade',(request,socket,head)=>{
    socket.on('error',()=>{});
    finishUpgrade=()=>remote.handleUpgrade(request,socket,head,ws=>remote.emit('connection',ws,request));
    if(!holdUpgrade)finishUpgrade();
  });
  upstream.listen(0,'127.0.0.1');
  await once(upstream,'listening');
  const upstreamUrl=`ws://127.0.0.1:${upstream.address().port}/`;
  const close=installRpcWebsocketProxy(proxy,{upstreamUrl,allowedOrigin:'http://fixture.local',readOnly,lifecycle});
  const connected=once(remote,'connection');
  proxy.listen(0,'127.0.0.1');
  await once(proxy,'listening');
  const url=`ws://127.0.0.1:${proxy.address().port}/api/solana/ws`;
  const options={origin:'http://fixture.local'};
  const client=new WebSocket(url,options);
  t.after(()=>{
    close();
    close.closeTransports?.();
    client.terminate();
    for(const socket of remote.clients)socket.terminate();
    proxy.close();
    remote.close();
    upstream.close();
  });
  await once(client,'open');
  await requested;
  return {client,close,lifecycle,connected,url,options,finishUpgrade,upstreamUrl};
}

const request=(id,method='sendTransaction')=>JSON.stringify({jsonrpc:'2.0',id,method,params:[]});
const result=(id)=>JSON.stringify({jsonrpc:'2.0',id,result:'ack'});
async function pingBarrier(socket){
  const pong=once(socket,'pong');
  socket.ping();
  await pong;
}
async function sendForward(client,upstream,payload){
  const received=once(upstream,'message');
  client.send(payload);
  assert.equal((await received)[0].toString(),payload);
}

test('RPC shutdown seals upgrades and discards known-unsent CONNECTING messages', {timeout:3000}, async t=>{
  const {client,close,lifecycle,connected,url,options,finishUpgrade}=await fixture(t,{holdUpgrade:true});
  client.send(request(1));
  await pingBarrier(client);
  close();
  close();
  client.send(request(2));
  await pingBarrier(client);
  const late=new WebSocket(url,options);
  await once(late,'error');
  finishUpgrade();
  const [socket]=await connected;
  const forwarded=[];
  socket.on('message',bytes=>forwarded.push(bytes));
  await pingBarrier(socket);
  await close.drain();
  assert.deepEqual(forwarded,[]);
  assert.equal(lifecycle.stats().active,0);

  const serverClose=WebSocketServer.prototype.close;
  let releaseServerClose,serverCloseReached;
  const serverClosed=new Promise(resolve=>{serverCloseReached=resolve;});
  const deferredServerClose=t.mock.method(WebSocketServer.prototype,'close',function(callback){
    if(typeof callback!=='function')return serverClose.call(this,callback);
    return serverClose.call(this,error=>{
      releaseServerClose=()=>callback(error);
      serverCloseReached();
    });
  });
  let closed=false;
  const transportClosed=close.closeTransports().then(()=>{closed=true;});
  await serverClosed;
  await new Promise(setImmediate);
  assert.equal(closed,false);
  deferredServerClose.mock.restore();
  releaseServerClose();
  await transportClosed;
});

test('RPC retirement holds OPEN forwards until their matching upstream responses', {timeout:3000}, async t=>{
  const {client,close,lifecycle,connected,upstreamUrl}=await fixture(t);
  const [socket]=await connected;
  await sendForward(client,socket,request(1));
  close();
  let drained=false;
  const draining=close.drain().then(()=>{drained=true;});
  assert.equal(lifecycle.stats().active,1);
  const unrelated=once(client,'message');
  socket.send(result('1'));
  await unrelated;
  assert.equal(drained,false);
  const response=once(client,'message');
  socket.send(result(1));
  assert.equal((await response)[0].toString(),result(1));
  await draining;
  await lifecycle.drain('operation');
  assert.equal(client.readyState,WebSocket.OPEN);
  const clientClosed=once(client,'close');
  const terminate=WebSocket.prototype.terminate;
  let outbound;
  const deferredTerminate=t.mock.method(WebSocket.prototype,'terminate',function(){
    if(this.url===upstreamUrl){outbound=this;return;}
    return terminate.call(this);
  });
  const transportClosed=close.closeTransports();
  assert.ok(transportClosed instanceof Promise);
  assert.equal(close.closeTransports(),transportClosed);
  let closed=false;
  void transportClosed.then(()=>{closed=true;});
  await clientClosed;
  await new Promise(setImmediate);
  assert.equal(closed,false);
  assert.equal(outbound.readyState,WebSocket.OPEN);
  deferredTerminate.mock.restore();
  const outboundClosed=once(outbound,'close');
  outbound.terminate();
  await transportClosed;
  assert.equal(outbound.readyState,WebSocket.CLOSED);
  await outboundClosed;
});

test('RPC retirement latches unconfirmed upstream loss before acknowledgment', {timeout:3000}, async t=>{
  const {client,close,lifecycle,connected}=await fixture(t);
  const [socket]=await connected;
  await sendForward(client,socket,request(1));
  close();
  const draining=assert.rejects(close.drain(),{code:'PROCESS_DRAIN_UNCONFIRMED'});
  socket.terminate();
  await draining;
  await assert.rejects(lifecycle.drain('operation'),{code:'PROCESS_DRAIN_UNCONFIRMED'});
  await assert.rejects(close.drain(),{code:'PROCESS_DRAIN_UNCONFIRMED'});
});

test('RPC retirement retains upstream ownership after a client disconnects', {timeout:3000}, async t=>{
  const {client,close,lifecycle,connected}=await fixture(t);
  const [socket]=await connected;
  await sendForward(client,socket,request(1));
  close();
  const clientClosed=once(client,'close');
  client.close();
  await clientClosed;
  assert.equal(lifecycle.stats().active,1);
  await pingBarrier(socket);
  socket.send(result(1));
  await close.drain();
  await lifecycle.drain('operation');
});

test('RPC shutdown waits for every identifiable member of a forwarded batch', {timeout:3000}, async t=>{
  const {client,close,connected}=await fixture(t);
  const [socket]=await connected;
  await sendForward(client,socket,`[${request(1)},${request('2')}]`);
  close();
  let drained=false;
  const draining=close.drain().then(()=>{drained=true;});
  const partial=once(client,'message');
  socket.send(`[${result(1)}]`);
  await partial;
  assert.equal(drained,false);
  socket.send(`[${result('2')}]`);
  await draining;
});

test('RPC retirement fails closed for reused in-flight response IDs', {timeout:3000}, async t=>{
  const {client,close,connected}=await fixture(t);
  const [socket]=await connected;
  await sendForward(client,socket,request(1));
  await sendForward(client,socket,request(1));
  close();
  await assert.rejects(close.drain(),{code:'PROCESS_DRAIN_UNCONFIRMED'});
});

test('RPC retirement fails closed for an opaque forward with no response ID', {timeout:3000}, async t=>{
  const {client,close,connected}=await fixture(t);
  const [socket]=await connected;
  await sendForward(client,socket,'{"jsonrpc":"2.0","method":"sendTransaction"}');
  close();
  await assert.rejects(close.drain(),{code:'PROCESS_DRAIN_UNCONFIRMED'});
});

test('read-only subscriptions drain on a matching upstream error response', {timeout:3000}, async t=>{
  const {client,close,connected}=await fixture(t,{readOnly:true});
  const [socket]=await connected;
  await sendForward(client,socket,request(1,'signatureSubscribe'));
  close();
  const response=once(client,'message');
  socket.send(JSON.stringify({jsonrpc:'2.0',id:1,error:{code:-32602,message:'invalid params'}}));
  await response;
  await close.drain();
});

for(const [name,id] of [['notification',undefined],['upstream subscription disconnect',1],['client subscription disconnect',2]]){
  test('read-only WebSocket '+name+' retires normally', {timeout:3000}, async t=>{
    const {client,close,connected,lifecycle}=await fixture(t,{readOnly:true});
    const [socket]=await connected;
    await sendForward(client,socket,request(id,'signatureSubscribe'));
    close();
    if(id!==undefined){
      const disconnected=once(client,'close');
      if(id===1)socket.terminate();
      else client.close();
      await disconnected;
    }
    await close.drain();
    await lifecycle.drain();
  });
}

function httpFixture({fetch,chargeRpcRate=async()=>true,centralized=false,method='sendTransaction',
  solanaRpcUrl='http://fixture.local',solanaCluster='devnet'}){
  const lifecycle=createProcessLifecycle();
  const request={jsonrpc:'2.0',id:5,method,params:['signed-by-wallet']};
  const {proxySolanaRpc}=createSolanaRpcProxy({
    lifecycle,store:{chargeRpcRate},solanaRpcUrl,solanaCluster,env:{},
    body:async()=>request,authorized:()=>false,clientKey:()=> 'fixture',rpcMethods:new Set([method]),
    json:(_res,status,body)=>({status,body}),fetch,centralized,
  });
  return {lifecycle,request,run:()=>lifecycle.runRoot({group:'http',name:'request'},
    ()=>proxySolanaRpc({headers:{},url:'/api/solana/rpc'},{}))};
}

test('a forwarded HTTP send stays owned past its response deadline until the matched reply',async t=>{
  t.mock.timers.enable({apis:['setTimeout']});
  const forwarded=Promise.withResolvers(),reply=Promise.withResolvers();
  const {lifecycle,request,run}=httpFixture({fetch:async(_url,options)=>{
    forwarded.resolve(JSON.parse(options.body));
    return reply.promise;
  }});
  const response=run();
  assert.deepEqual(await forwarded.promise,request);
  t.mock.timers.tick(15_000);
  try {assert.equal((await response).status,502);}
  finally {
    let drained=false;
    const drain=lifecycle.drain().then(()=>{drained=true;});
    await new Promise(setImmediate);
    try{assert.equal(drained,false);}
    finally{reply.resolve({status:200,json:async()=>({jsonrpc:'2.0',id:5,result:'signature'})});}
    await drain;
  }
});

for(const [name,fetch,status,ambiguous,centralized] of [
  ['wrong JSON-RPC ID',async()=>({status:200,json:async()=>({jsonrpc:'2.0',id:'5',result:'signature'})}),502,true],
  ['missing JSON-RPC outcome',async()=>({status:200,json:async()=>({jsonrpc:'2.0',id:5})}),502,true],
  ['gateway transport loss',async()=>({status:503,json:async()=>({jsonrpc:'2.0',id:5,error:{code:-32005,message:'RPC upstream is unavailable.'}})}),503,true,true],
  ['matched JSON-RPC error',async()=>({status:200,json:async()=>({jsonrpc:'2.0',id:5,error:{code:-32002,message:'Simulation failed'}})}),200,false],
  ['gateway queue refusal',async()=>({status:503,headers:new Headers({'x-funded-rpc-write-outcome':'v1-unsent'}),json:async()=>({jsonrpc:'2.0',id:5,error:{code:-32005,message:'RPC gateway queue deadline or capacity reached.'}})}),503,false,true],
  ['gateway cooldown refusal',async()=>({status:429,headers:new Headers({'x-funded-rpc-write-outcome':'v1-unsent'}),json:async()=>({jsonrpc:'2.0',id:5,error:{code:-32005,message:'RPC provider is cooling down; retry later.'}})}),429,false,true],
  ['gateway ambiguous provider throttle',async()=>({status:429,json:async()=>({jsonrpc:'2.0',id:5,error:{code:-32005,message:'RPC provider is rate limited; retry later.'}})}),429,true,true],
  ['provider HTTP rate refusal',async()=>({status:429,json:async()=>null}),429,false],
  ['direct HTTP throttle with contradictory result',async()=>({status:429,json:async()=>({jsonrpc:'2.0',id:5,result:'signature'})}),429,true],
  ['direct HTTP throttle with a lost response body',async()=>({status:429,json:async()=>{throw new TypeError('connection reset');}}),429,true],
]){
  test('HTTP write retirement classifies '+name,async()=>{
    const {lifecycle,run}=httpFixture({fetch,centralized});
    assert.equal((await run()).status,status);
    if(ambiguous)await assert.rejects(lifecycle.drain(['http','operation']),{code:'PROCESS_DRAIN_UNCONFIRMED'});
    else await lifecycle.drain();
  });
}

for(const method of ['sendTransaction','requestAirdrop']){
  test('HTTP '+method+' remains unconfirmed when upstream disconnects after receiving the request',{timeout:3000},async t=>{
    const received=Promise.withResolvers();
    const upstream=createServer(async req=>{
      const chunks=[];
      for await(const chunk of req)chunks.push(chunk);
      received.resolve(JSON.parse(Buffer.concat(chunks).toString()));
      req.socket.destroy();
    });
    upstream.listen(0,'127.0.0.1');
    await once(upstream,'listening');
    t.after(()=>new Promise(resolve=>{upstream.closeAllConnections();upstream.close(resolve);}));
    const {lifecycle,request,run}=httpFixture({method,solanaRpcUrl:`http://127.0.0.1:${upstream.address().port}`});
    const response=run();
    assert.deepEqual(await received.promise,request);
    assert.equal((await response).status,502);
    await assert.rejects(lifecycle.drain('http'),{code:'PROCESS_DRAIN_UNCONFIRMED'});
  });
}

test('HTTP local rate refusal admits no write and retires normally',async()=>{
  const {lifecycle,run}=httpFixture({chargeRpcRate:async()=>false,fetch:()=>assert.fail('nothing was forwarded')});
  assert.equal((await run()).status,429);
  await lifecycle.drain();
});

test('HTTP Mainnet write policy refusal admits no write and retires normally',async()=>{
  const {lifecycle,run}=httpFixture({solanaCluster:'mainnet-beta',fetch:()=>assert.fail('nothing was forwarded')});
  assert.equal((await run()).status,403);
  await lifecycle.drain();
});

const gatewayOutcomeHeader='x-funded-rpc-write-outcome';
const upstreamResponse=(id,result)=>({status:200,headers:{},body:{jsonrpc:'2.0',id,result}});
async function gatewayFixture(t,{write,wrapTransport=transport=>transport,maxQueue=48,legacy=false,initialize=true}){
  let writes=0,evidence;
  const gateway=createRpcGateway({minIntervalMs:0,sendIntervalMs:0,maxQueue,
    transport:wrapTransport(async request=>{
      if(request.method==='getGenesisHash')return upstreamResponse(request.id,RPC_GATEWAY_DEVNET_GENESIS);
      writes++;
      return write(request);
    })});
  if(initialize)assert.equal(await gateway.initialize(),true);
  const server=createRpcGatewayServer({gateway:legacy ? {
    stats:gateway.stats,
    async request(input){
      const {httpStatus,body}=await gateway.request(input);
      return {httpStatus,body};
    },
  } : gateway});
  server.listen(0,'127.0.0.1');
  await once(server,'listening');
  t.after(async()=>{
    server.closeAllConnections();
    await new Promise(resolve=>server.close(resolve));
    gateway.close();
  });
  const {lifecycle,run,request}=httpFixture({centralized:true,solanaRpcUrl:`http://127.0.0.1:${server.address().port}`,
    fetch:async(...args)=>{const response=await fetch(...args);evidence=response.headers.get(gatewayOutcomeHeader);return response;}});
  return {lifecycle,run,request,writes:()=>writes,evidence:()=>evidence};
}

const rpcError={code:-32002,message:'Transaction simulation failed'};
const normalizedQuota=({id})=>({status:200,body:{jsonrpc:'2.0',id,error:{code:429}}});
for(const [name,options,status,header,confirmed,writeCount] of [
  ['contradiction before normalization',{write:({id})=>({status:200,headers:{[gatewayOutcomeHeader]:'v1-completed'},
    body:{jsonrpc:'2.0',id,result:'signature',error:rpcError}})},200,'v1-unconfirmed',false,1],
  ['contradiction in the fallback provider',{
    write:()=>({status:429,body:null}),
    wrapTransport:primary=>createRpcFailoverTransport({primary,
      publicOptions:{minIntervalMs:0,sendIntervalMs:0},
      publicTransport:async({id,method})=>method==='getGenesisHash' ? upstreamResponse(id,RPC_GATEWAY_DEVNET_GENESIS) :
        {status:200,body:{jsonrpc:'2.0',id,result:'signature',error:rpcError}},
    }),
  },200,'v1-unconfirmed',false,1],
  ['fallback success after uncertain primary quota',{write:normalizedQuota,wrapTransport:primary=>createRpcFailoverTransport({
    primary,publicOptions:{minIntervalMs:0,sendIntervalMs:0},
    publicTransport:async({id,method})=>upstreamResponse(id,method==='getGenesisHash'?RPC_GATEWAY_DEVNET_GENESIS:'signature'),
  })},200,'v1-unconfirmed',false,1],
  ['rotation success after uncertain primary quota',{write:normalizedQuota,wrapTransport:transport=>createRotatingRpcTransport({
    paid:[{name:'secondary',transport:async({id,method})=>
      upstreamResponse(id,method==='getGenesisHash'?RPC_GATEWAY_DEVNET_GENESIS:'signature')},{name:'primary',transport}],
  })},200,'v1-unconfirmed',false,1],
  ['native success',{write:({id})=>upstreamResponse(id,'signature')},200,'v1-completed',true,1],
  ['native matched error',{write:({id})=>({status:200,body:{jsonrpc:'2.0',id,error:rpcError}})},200,'v1-completed',true,1],
  ['native HTTP rate refusal',{write:()=>({status:429,body:null})},429,'v1-unsent',true,1],
  ['native HTTP throttle with result',{write:({id})=>({status:429,body:{jsonrpc:'2.0',id,result:'signature'}})},429,'v1-unconfirmed',false,1],
  ['normalized provider HTTP unavailable',{write:()=>({status:503,body:null})},429,'v1-unconfirmed',false,1],
  ['gateway network readiness refusal',{initialize:false,write:()=>assert.fail('gateway did not forward')},503,'v1-unsent',true,0],
  ['legacy normalized error without evidence',{legacy:true,write:({id})=>({status:200,body:{jsonrpc:'2.0',id,error:rpcError}})},200,null,false,1],
]){
  test('centralized HTTP gateway preserves write evidence for '+name,{timeout:3000},async t=>{
    const fixture=await gatewayFixture(t,options);
    const response=await fixture.run();
    assert.equal(response.status,status);
    assert.equal(response.body.id,fixture.request.id);
    assert.equal(fixture.writes(),writeCount);
    if(confirmed)await fixture.lifecycle.drain();
    else await assert.rejects(fixture.lifecycle.drain('http'),{code:'PROCESS_DRAIN_UNCONFIRMED'});
    assert.equal(fixture.evidence(),header);
  });
}
