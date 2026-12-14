import test from 'node:test';
import assert from 'node:assert/strict';
import {createServer} from 'node:http';
import {once} from 'node:events';
import {setImmediate as turn} from 'node:timers/promises';
import {WebSocket} from 'ws';
import {createLiveHub} from '../server/live/hub.mjs';
import {installLiveData} from '../server/live/install.mjs';
import {createMainnetMarketRoutes} from '../server/routes/mainnet-market.mjs';
import {createSettlementStatusReader} from '../server/settlement-status-reader.mjs';
import {createWalletHoldingsRoute} from '../server/routes/wallet-holdings.mjs';
import {createWorkerLifecycle} from '../server/worker-lifecycle.mjs';

test('live stop drops queued and dirty refreshes but drain joins the active read', async () => {
  const pending = Promise.withResolvers();
  const reads = [];
  const hub = createLiveHub({ maxConcurrent:1, read:path => {
    reads.push(path); return pending.promise;
  } });
  const first = hub.load('/api/token-chat/feed');
  const second = hub.load('/api/callouts');
  await turn();
  hub.refreshDemanded('/api/token-chat/feed');
  hub.stop();
  hub.start();
  hub.refreshNow('/api/analytics/summary');
  let drained = false;
  const drain = hub.drain().then(() => { drained = true; });
  await turn();
  assert.equal(drained,false);
  assert.equal(await second,null);
  pending.resolve({status:200,body:'{}'});
  await Promise.all([first,drain]);
  assert.deepEqual(reads,['/api/token-chat/feed']);
});

test('live admission stops before existing sockets close at the transport stage', async t => {
  const server = createServer();
  let transportClosed = false;
  server.once('upgrade',(_req,socket)=>socket.once('close',()=>{transportClosed=true;}));
  const handle = installLiveData({server,handle:(_req,res) => res.end(),env:{}});
  server.listen(0,'127.0.0.1');
  await once(server,'listening');
  const client = new WebSocket(`ws://127.0.0.1:${server.address().port}/api/live`,{origin:'http://localhost'});
  t.after(() => { client.terminate(); server.close(); });
  await once(client,'open');
  const closed = once(client,'close');
  assert.equal(typeof handle.stop,'function');
  handle.stop();
  await handle.drain();
  assert.equal(transportClosed,false);
  assert.equal(client.readyState,WebSocket.OPEN);
  const pong=once(client,'pong');
  client.send(JSON.stringify({op:'sub',paths:['/api/token-chat/feed']}));
  client.ping();
  await pong;
  assert.equal(handle.liveHub.stats().topics,0);
  const late = new WebSocket(client.url,{origin:'http://localhost'});
  await assert.rejects(once(late,'open'),/503/);
  await handle.closeTransports();
  assert.equal(transportClosed,true);
  await closed;
});

test('market stop cancels later warmers and drain waits for the active Jupiter warmup', async t => {
  t.mock.timers.enable({apis:['setTimeout','setInterval']});
  const originalOwner=process.env.FUNDED_TRADE_FEE_OWNER;
  delete process.env.FUNDED_TRADE_FEE_OWNER;
  t.after(()=>{
    if(originalOwner!==undefined)process.env.FUNDED_TRADE_FEE_OWNER=originalOwner;
  });
  const pending = Promise.withResolvers();
  let quotes = 0, inventories = 0, drained = false;
  const handle = createMainnetMarketRoutes({solanaCluster:'mainnet-beta',solanaRpcUrl:'http://127.0.0.1',
    free:{jupQuote:() => { quotes++; return pending.promise; }},
    store:{read:async () => { inventories++; return {}; }}});
  t.mock.timers.tick(8000);
  assert.equal(quotes,1);
  handle.close();
  const drain = handle.drain().then(() => { drained = true; });
  t.mock.timers.tick(240000);
  await turn();
  assert.equal(drained,false);
  assert.equal(inventories,0);
  pending.reject(new Error('provider unavailable'));
  await drain;
});

test('settlement reader drains raw proof work after deadlines and stops its progress retry', async t => {
  t.mock.timers.enable({apis:['setTimeout']});
  const pending = Promise.withResolvers(), entered = Promise.withResolvers();
  let reads = 0, proofs = 0, drained = false;
  const reader = createSettlementStatusReader({autoResumeProgress:true,responseWaitMs:1,verificationTimeoutMs:10,progressRetryMs:5,
    readSnapshot:async () => { reads++; return {identity:{cluster:'devnet'},state:{}}; },
    verify:({onProgress}) => { proofs++; onProgress(); entered.resolve(); return pending.promise; }});
  const response = reader();
  await entered.promise;
  t.mock.timers.tick(1);
  assert.equal((await response).status,'pending');
  t.mock.timers.tick(10);
  await turn();
  assert.equal(typeof reader.stop,'function');
  reader.stop();
  const drain = reader.drain().then(() => { drained = true; });
  t.mock.timers.tick(100);
  await turn();
  assert.equal(drained,false);
  assert.equal((await reader()).status,'unavailable');
  pending.reject(new Error('provider unavailable'));
  await drain;
  assert.equal(reads,1);
  assert.equal(proofs,1);
});

test('wallet holdings can finish its response while its market owner drains name lookups', async t => {
  t.mock.timers.enable({apis:['setTimeout']});
  const worker=createWorkerLifecycle({name:'wallet-holdings-test',group:'maintenance'});
  const pending=Promise.withResolvers();
  const mint='So11111111111111111111111111111111111111111';
  let lookups=0, status, drained=false;
  const holdings=createWalletHoldingsRoute({
    connection:()=>({getBalance:async()=>0,getParsedTokenAccountsByOwner:async()=>({
      value:[{account:{data:{parsed:{info:{mint,tokenAmount:{amount:'1',uiAmountString:'1',decimals:0}}}}}}],
    })}),
    free:{dexTokens:async()=>new Map(),jupPrices:async()=>new Map(),
      jupToken:()=>++lookups===1?Promise.resolve(null):pending.promise},
    respond:(_res,code)=>{status=code;},
    runBackground:work=>{void worker.run(work);},
  });
  await holdings({method:'GET'},{},new URL('http://localhost/api/wallets/11111111111111111111111111111111/holdings'));
  assert.equal(status,200);
  assert.equal(lookups,2);
  worker.stop();
  const drain=worker.drain().then(()=>{drained=true;});
  await turn();
  assert.equal(drained,false);
  pending.resolve({symbol:'TEST'});
  await turn();
  t.mock.timers.tick(400);
  await drain;
});
