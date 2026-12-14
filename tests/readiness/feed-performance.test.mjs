import test from 'node:test';
import assert from 'node:assert/strict';
import {createServer} from 'node:http';
import {once} from 'node:events';
import {WebSocket} from 'ws';
import {createLiveHub} from '../../server/live/hub.mjs';
import {installLiveData} from '../../server/live/install.mjs';
import {createRpcStartQueue} from '../../server/rpc-start-queue.mjs';
import {createRpcGateway,RPC_GATEWAY_DEVNET_GENESIS} from '../../server/rpc-gateway.mjs';
import {createLatencyMetrics} from '../../server/latency-metrics.mjs';
import {rpcGatewayCapacity} from '../../server/rpc-gateway-pacing.mjs';
import {createMainnetTradeLedger} from '../../server/mainnet-trade-ledger.mjs';
import {startLiveAccountFeed} from '../../server/live/account-feed.mjs';
import {onLiveTrade,publishLiveTrade} from '../../server/live/invalidation.mjs';
const sleep=ms=>new Promise(r=>setTimeout(r,ms));
const path='/api/market/sol-usd';

test('cold display reads share one refresh and hot reads avoid provider work',async()=>{
  let reads=0;const hub=createLiveHub({read:async()=>{reads++;await sleep(10);return {status:200,body:'{"price":1}'};}});
  const answers=await Promise.all(Array.from({length:30},()=>hub.load(path)));
  assert.equal(reads,1);assert.equal(answers.length,30);assert.equal(hub.lookup(path).state,'fresh');assert.equal(reads,1);
});
test('failed cold topics respect backoff and resume after the deadline',async()=>{
  let now=100000,reads=0;
  const hub=createLiveHub({now:()=>now,read:async()=>{reads++;throw Error('offline');}});
  assert.equal((await hub.load(path)).status,503);await hub.load(path);assert.equal(reads,1);
  now+=30001;await hub.load(path);assert.equal(reads,2);
});
test('snapshot refresh concurrency is bounded across different topics',async()=>{
  let active=0,peak=0;
  const hub=createLiveHub({maxConcurrent:2,read:async()=>{peak=Math.max(peak,++active);await sleep(5);active--;return{status:200,body:'{}'};}});
  await Promise.all(['/api/launches','/api/boosts','/api/callouts',path].map(p=>hub.load(p)));
  assert.equal(peak,2);assert.equal(hub.stats().queuedRefreshes,0);
});
test('stale snapshots retain their original timestamp during failed refreshes',async()=>{
  let now=100000,fail=false;
  const hub=createLiveHub({now:()=>now,read:async()=>{if(fail)throw Error();return{status:200,body:'{}'};}});
  await hub.load(path);now+=16000;fail=true;
  assert.equal(hub.lookup(path).state,'stale');await sleep(0);
  assert.equal(hub.snapshot(path).at,100000);now+=60000;assert.equal(hub.lookup(path),null);
});
test('interactive reads bypass a block pacing delay without exceeding the global start budget',async()=>{
  let now=0;const starts=[];
  const queue=createRpcStartQueue({maxConcurrent:2,minIntervalMs:10,blockIntervalMs:1000,sendIntervalMs:1000,maxQueue:10,maxQueueWaitMs:5000,now:()=>now,wait:async ms=>{now+=ms;await Promise.resolve();},onStart:()=>starts.push(now)});
  const first=await queue.acquire('getBlock');first();
  const order=[];
  const block=queue.acquire('getBlock').then(release=>{order.push('block');release();});
  const account=queue.acquire('getAccountInfo').then(release=>{order.push('account');release();});
  await Promise.all([block,account]);assert.deepEqual(order,['account','block']);
  assert.ok(starts[1]>=10&&starts[1]<1000);assert.ok(starts[2]>=1000);
});
test('queue bounds and deadlines reject instead of forwarding expired work',async()=>{
  let now=0;const queue=createRpcStartQueue({maxConcurrent:1,minIntervalMs:10,blockIntervalMs:100,sendIntervalMs:100,maxQueue:2,maxQueueWaitMs:50,now:()=>now});
  const release=await queue.acquire('getBalance');const expired=queue.acquire('getBalance');
  assert.equal(await queue.acquire('getBalance'),null);now=100;release();assert.equal(await expired,null);
});
test('gateway still coalesces reads and does not cache mutable balances or replay writes',async()=>{
  let calls=0;
  const gateway=createRpcGateway({minIntervalMs:0,sendIntervalMs:0,transport:async input=>{calls++;await sleep(2);return{status:200,body:{jsonrpc:'2.0',id:input.id,result:input.method==='getGenesisHash'?RPC_GATEWAY_DEVNET_GENESIS:42}};}});
  await gateway.initialize();
  const request=method=>gateway.request({jsonrpc:'2.0',id:1,method,params:[]});
  await Promise.all([request('getBalance'),request('getBalance')]);assert.equal(calls,2);
  await request('getBalance');assert.equal(calls,3);
  await Promise.all([request('sendTransaction'),request('sendTransaction')]);assert.equal(calls,5);
  assert.equal(gateway.stats().latency.provider.count,5);gateway.close();
});
test('HTTP snapshot misses coalesce and authenticated reads bypass shared snapshots',async t=>{
  let reads=0;const server=createServer();
  const handle=installLiveData({server,handle:async(req,res)=>{reads++;await sleep(10);res.writeHead(200,{'content-type':'application/json'});res.end(JSON.stringify({price:1,private:Boolean(req.headers.cookie)}));}});
  server.on('request',(req,res)=>{void handle(req,res);});server.listen(0,'127.0.0.1');await once(server,'listening');
  t.after(()=>new Promise(resolve=>{server.closeAllConnections();server.close(resolve);}));
  const url=`http://127.0.0.1:${server.address().port}`;
  const answers=await Promise.all(Array.from({length:12},()=>fetch(url+path)));
  assert.equal(reads,1);assert.ok(answers.every(r=>r.headers.get('x-live-cache')==='fresh'));
  assert.equal((await (await fetch(url+path,{headers:{cookie:'session=test'}})).json()).private,true);assert.equal(reads,2);
  const metrics=await (await fetch(url+'/api/live/status')).json();assert.ok(metrics.apiLatency.api.count>=13);
});
test('ledger board returns persisted data immediately while indexing is stalled',async()=>{
  let finish;
  const ledger=createMainnetTradeLedger({store:{read:async()=>({}),update:async()=>{}},rpcUrl:'unused',feeOwner:'11111111111111111111111111111111',connectionFactory:()=>({getSignaturesForAddress:()=>new Promise(resolve=>{finish=resolve;})})});
  const result=await Promise.race([ledger.board(),sleep(100).then(()=>{throw Error('display waited for RPC');})]);
  assert.equal(result.refreshing,true);assert.equal(result.stale,true);finish([]);await ledger.sync();
});
test('capacity overrides are explicit and bounded',()=>{
  const defaults={minIntervalMs:150,maxConcurrent:4};assert.deepEqual(rpcGatewayCapacity(defaults,{}),defaults);
  assert.equal(rpcGatewayCapacity(defaults,{FUNDED_RPC_READ_RPS:'20'}).minIntervalMs,50);
  assert.throws(()=>rpcGatewayCapacity(defaults,{FUNDED_RPC_MAX_CONCURRENT:'0'}));
});
test('latency histograms report percentiles with bounded cardinality',()=>{
  const metrics=createLatencyMetrics();[10,20,30,40,100].forEach(ms=>metrics.observe('api',ms));
  assert.equal(metrics.snapshot().api.p95Ms,100);assert.equal(metrics.snapshot().api.count,5);
  for(let i=0;i<1000;i++)metrics.observe(String(i),1);assert.equal(Object.keys(metrics.snapshot()).length,100);
});
test('account notifications are finalized refresh hints and unsubscribe on stop',async()=>{
  let callback,removed=0,hints=0;
  const feed=await startLiveAccountFeed({rpcUrl:'unused',wsUrl:'wss://example.invalid',cluster:'devnet',
    accounts:[{address:'11111111111111111111111111111111',mint:'11111111111111111111111111111111'}],notify:()=>hints++,
    connectionFactory:()=>({getGenesisHash:async()=>RPC_GATEWAY_DEVNET_GENESIS,
      onAccountChange:(_address,cb,commitment)=>{assert.equal(commitment,'finalized');callback=cb;return 7;},
      removeAccountChangeListener:async id=>{assert.equal(id,7);removed++;}})});
  callback({},{slot:10});assert.equal(hints,1);assert.equal(feed.stats().notifications,1);
  await feed.stop();callback({},{slot:11});assert.equal(hints,1);assert.equal(removed,1);
});
test('display observer failures cannot fail a committed trade',()=>{
  const stop=onLiveTrade(()=>{throw Error('UI failed');});
  try{assert.doesNotThrow(()=>publishLiveTrade('mint'));}finally{stop();}
});
test('committed trade hints push refreshed snapshots to subscribed browsers',async t=>{
  let version=0;const server=createServer();
  const handle=installLiveData({server,handle:(_req,res)=>{res.writeHead(200,{'content-type':'application/json'});res.end(JSON.stringify({version:++version}));}});
  server.on('request',(req,res)=>{void handle(req,res);});server.listen(0,'127.0.0.1');await once(server,'listening');
  const origin=`http://127.0.0.1:${server.address().port}`;
  const socket=new WebSocket(origin.replace('http:','ws:')+'/api/live',{origin});
  t.after(()=>new Promise(resolve=>{socket.terminate();server.closeAllConnections();server.close(resolve);}));
  await once(socket,'open');
  const first=once(socket,'message');socket.send(JSON.stringify({op:'sub',paths:['/api/analytics/summary']}));
  assert.equal(JSON.parse((await first)[0]).body.version,1);
  const next=once(socket,'message');publishLiveTrade('11111111111111111111111111111111');
  const pushed=JSON.parse((await next)[0]);assert.equal(pushed.op,'snap');assert.equal(pushed.body.version,2);
});
test('disabled topic errors preserve their original HTTP status without repeated work',async()=>{
  let reads=0;
  const hub=createLiveHub({read:async()=>{reads++;return{status:404,body:'{"error":"disabled"}'};}});
  assert.equal((await hub.load(path)).status,404);assert.equal((await hub.load(path)).status,404);assert.equal(reads,1);
});
test('account feed rejects a mismatched RPC before subscribing',async()=>{
  await assert.rejects(startLiveAccountFeed({rpcUrl:'unused',wsUrl:'wss://example.invalid',cluster:'devnet',accounts:[],
    connectionFactory:()=>({getGenesisHash:async()=> 'wrong-network'})}),/network mismatch/);
});
