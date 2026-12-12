import test from 'node:test';
import assert from 'node:assert/strict';
import {createServer} from 'node:http';
import {once} from 'node:events';
import {WebSocket} from 'ws';
import {installLiveData} from '../server/live/install.mjs';
import {publishLiveTrade} from '../server/live/invalidation.mjs';
const path='/api/tokens/11111111111111111111111111111111/onchain';
test('HTTP and browser snapshots preserve source provenance and expose subscription health',async t=>{
  const freshness={cluster:'devnet',sourceSlot:42,commitment:'finalized',observedAt:1000,indexedAt:1100};
  const server=createServer();const handle=installLiveData({server,getFeedStats:()=>({subscriptions:7}),handle:(_req,res)=>{res.writeHead(200,{'content-type':'application/json'});res.end(JSON.stringify({freshness,slot:42}));}});
  server.on('request',handle);server.listen(0,'127.0.0.1');await once(server,'listening');
  const origin=`http://127.0.0.1:${server.address().port}`;
  const socket=new WebSocket(origin.replace('http:','ws:')+'/api/live',{origin});
  const opened=once(socket,'open');
  t.after(()=>new Promise(resolve=>{socket.terminate();server.closeAllConnections();server.close(resolve);}));
  const response=await fetch(origin+path);assert.equal(response.headers.get('x-live-source-slot'),'42');
  await opened;const message=once(socket,'message');socket.send(JSON.stringify({op:'sub',paths:[path]}));
  const pushed=JSON.parse((await message)[0]);assert.deepEqual(pushed.freshness,freshness);
  const status=await (await fetch(origin+'/api/live/status')).json();assert.equal(status.accountFeed.subscriptions,7);
});

test('cached snapshots sent to reconnecting clients do not inflate event delivery latency',async t=>{
  let version=0;const clients=[];
  const server=createServer();const handle=installLiveData({server,handle:(_req,res)=>{res.writeHead(200,{'content-type':'application/json'});res.end(JSON.stringify({version:version++}));}});
  server.on('request',handle);server.listen(0,'127.0.0.1');await once(server,'listening');
  const origin=`http://127.0.0.1:${server.address().port}`;
  t.after(()=>new Promise(resolve=>{clients.forEach(client=>client.terminate());server.closeAllConnections();server.close(resolve);}));
  const subscribe=async()=>{const socket=new WebSocket(origin.replace('http:','ws:')+'/api/live',{origin});clients.push(socket);await once(socket,'open');const next=once(socket,'message');socket.send(JSON.stringify({op:'sub',paths:[path]}));await next;return socket;};
  const first=await subscribe();const update=once(first,'message');
  publishLiveTrade('11111111111111111111111111111111');await update;
  const before=await(await fetch(origin+'/api/live/status')).json();
  assert.equal(before.apiLatency.eventToPush.count,1,'the fresh event must be measured');
  await subscribe();
  const after=await(await fetch(origin+'/api/live/status')).json();
  assert.deepEqual(after.apiLatency.eventToPush,before.apiLatency.eventToPush,'a cached replay has no new event delivery latency');
});
