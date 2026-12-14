import test from 'node:test';
import assert from 'node:assert/strict';
import {createServer} from 'node:http';
import {once} from 'node:events';
import {parseRpcJson} from '../../server/rpc-json.mjs';
import {createRpcUpstreamTransport,createRpcGateway} from '../../server/rpc-gateway.mjs';
import {createRedisRpcCache} from '../../server/redis-rpc-cache.mjs';

const raw='{"rentEpoch":18446744073709551615,"lamports":9007199254740993,"negative":-9007199254740993,"slot":527608664,"amount":"18446744073709551615","price":1.25}';
const check=value=>{
  const json=JSON.stringify(value);
  assert.match(json,/"rentEpoch":18446744073709551615/);
  assert.match(json,/"lamports":9007199254740993/);
  assert.match(json,/"negative":-9007199254740993/);
  assert.doesNotMatch(json,/1\.8446744/);
};

test('RPC parsing preserves exact u64 numeric tokens and ordinary value types',()=>{
  const value=parseRpcJson(raw);check(value);
  assert.equal(value.slot,527608664);assert.equal(value.price,1.25);
  assert.equal(value.amount,'18446744073709551615');
  assert.throws(()=>parseRpcJson('{invalid'));
  assert.equal(JSON.stringify(parseRpcJson('{"text":"\\\"rentEpoch\\\":18446744073709551615"}')),
    '{"text":"\\\"rentEpoch\\\":18446744073709551615"}');
});

test('HTTP upstream and gateway preserve u64 values through coalescing and history caching',async()=>{
  const server=createServer(async(req,res)=>{
    let text='';for await(const part of req)text+=part;
    const request=JSON.parse(text),result=request.method==='getGenesisHash'
      ? '"EtWTRABZaYq6iMfeYKouRu166VU2xqa1wcaWoxPkrZBG"' : raw;
    res.setHeader('content-type','application/json');
    res.end(`{"jsonrpc":"2.0","id":${JSON.stringify(request.id)},"result":${result}}`);
  });
  server.listen(0,'127.0.0.1');await once(server,'listening');
  const transport=createRpcUpstreamTransport(`http://127.0.0.1:${server.address().port}`);
  const gateway=createRpcGateway({transport,minIntervalMs:0,blockIntervalMs:0});
  try{
    assert.equal(await gateway.initialize(),true);
    const input={jsonrpc:'2.0',id:1,method:'getTransaction',params:['public-signature',{commitment:'finalized'}]};
    const results=await Promise.all([gateway.request(input),gateway.request({...input,id:2})]);
    for(const result of results)check(result.body.result);
    check((await gateway.request({...input,id:3})).body.result);
    assert(gateway.stats().cacheHits>0);
  }finally{gateway.close();await new Promise(resolve=>server.close(resolve));}
});

test('Redis RPC cache rehydrates exact numeric tokens without converting them to strings',async()=>{
  const rows=new Map();
  const client={isReady:true,isOpen:true,on:()=>{},connect:async()=>{},destroy:()=>{},
    get:async key=>rows.get(key)??null,set:async(key,value)=>rows.set(key,value)};
  const cache=createRedisRpcCache({url:'redis://localhost:6379',genesis:'devnet-test',createClientImpl:()=>client});
  try{
    await cache.start();await cache.set('history',{httpStatus:200,body:{jsonrpc:'2.0',result:parseRpcJson(raw)}},10000);
    const entry=await cache.get('history');assert(entry);check(entry.response.body.result);
    assert.equal(entry.response.body.result.slot,527608664);
  }finally{cache.close();}
});
