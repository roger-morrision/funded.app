import test from 'node:test';
import assert from 'node:assert/strict';
import {createHash} from 'node:crypto';
import bs58 from 'bs58';
import {createHeliusBonusPriceReader,BONUS_USD_FEEDS} from '../../server/daily-bonus-helius-price.mjs';

const rpcUrl='https://mainnet.helius-rpc.com/?api-key=unit-test';
const beforeTime=1796126400,signature=bs58.encode(Buffer.alloc(64,7));
function transaction(){
  const data=Buffer.alloc(101);
  createHash('sha256').update('global:update_price_feed').digest().subarray(0,8).copy(data);
  data.writeUInt32LE(85,8);Buffer.from(BONUS_USD_FEEDS.SOL.id,'hex').copy(data,13);
  data.writeBigInt64BE(2000000000n,45);data.writeBigUInt64BE(1000n,53);data.writeInt32BE(-8,61);
  data.writeBigInt64BE(BigInt(beforeTime-2),65);data.writeBigInt64BE(BigInt(beforeTime-3),73);
  return {slot:100,blockTime:beforeTime-1,meta:{err:null},transaction:{signatures:[signature],message:{
    accountKeys:['pythWSnswVUd12oZpeFP8e9CVaEqJg25g1Vtc2biRsT','rec5EKMGg6MxZYaMdyBfgwp4d5rB9T1VQH5pJv5LtFJ',BONUS_USD_FEEDS.SOL.account],
    instructions:[{programIdIndex:0,accounts:[0,1,0,0,0,2],data:bs58.encode(data)}]}}};
}
const response=(method,{finality='finalized'}={})=>Response.json({jsonrpc:'2.0',id:1,result:
  method==='getGenesisHash'?'5eykt4UsFv8P8NJdTREpY1vzqKqZKvdpKuc147dw2N9d':
    method==='getTransactionsForAddress'?{data:[transaction()]}:
      method==='getTransaction'?transaction():{value:[{slot:100,confirmationStatus:finality}]}});
const rateLimited=()=>new Response('rate limited',{status:429});

test('historical price reader retries a bounded 429 and still verifies exact finalized Pyth evidence',async()=>{
  let calls=0;
  const read=createHeliusBonusPriceReader({rpcUrl,minIntervalMs:1,retryBaseMs:1,fetchImpl:async(_url,options)=>{
    calls++;return calls===1?rateLimited():response(JSON.parse(options.body).method);
  }});
  const proof=await read({asset:'SOL',beforeTime});
  assert.equal(proof.signature,signature);assert.equal(proof.feedId,BONUS_USD_FEEDS.SOL.id);
  assert.equal(proof.price,'2000000000');assert.equal(calls,5);
});

test('historical price reader stops after four rate-limited attempts',async()=>{
  let calls=0;const read=createHeliusBonusPriceReader({rpcUrl,minIntervalMs:1,retryBaseMs:1,
    fetchImpl:async()=>{calls++;return rateLimited();}});
  await assert.rejects(read({asset:'SOL',beforeTime}),/HTTP 429/);assert.equal(calls,4);
});

test('historical price reader serializes and paces the finalized transaction and status requests',async()=>{
  let active=0,maxActive=0;const starts=[];
  const read=createHeliusBonusPriceReader({rpcUrl,minIntervalMs:5,retryBaseMs:1,fetchImpl:async(_url,options)=>{
    active++;maxActive=Math.max(maxActive,active);starts.push(performance.now());
    await new Promise(resolve=>setTimeout(resolve,3));active--;
    return response(JSON.parse(options.body).method);
  }});
  await read({asset:'SOL',beforeTime});
  assert.equal(maxActive,1);assert.equal(starts.length,4);
  for(let i=1;i<starts.length;i++)assert.ok(starts[i]-starts[i-1]>=4);
});

test('a queued historical price cancellation rejects before dispatch and cannot poison the next read',async()=>{
  const controller=new AbortController();let calls=0,finish,entered;
  const firstEntered=new Promise(resolve=>{entered=resolve;});
  const read=createHeliusBonusPriceReader({rpcUrl,minIntervalMs:1,retryBaseMs:1,fetchImpl:async(_url,options)=>{
    calls++;if(calls===1){entered();return new Promise(resolve=>{finish=resolve;});}
    return response(JSON.parse(options.body).method);
  }});
  const first=read({asset:'SOL',beforeTime});await firstEntered;
  const queued=read({asset:'SOL',beforeTime,signal:controller.signal});
  controller.abort(new Error('Cancelled queued price'));
  await assert.rejects(queued,/Cancelled queued price/);assert.equal(calls,1);
  finish(response('getGenesisHash'));assert.equal((await first).signature,signature);
});

test('historical price cancellation interrupts rate-limit backoff without another request',async()=>{
  const controller=new AbortController();let calls=0,entered;
  const firstEntered=new Promise(resolve=>{entered=resolve;});
  const read=createHeliusBonusPriceReader({rpcUrl,minIntervalMs:1,retryBaseMs:100,fetchImpl:async()=>{
    calls++;entered();return rateLimited();
  }});
  const pending=read({asset:'SOL',beforeTime,signal:controller.signal});await firstEntered;
  await new Promise(resolve=>setTimeout(resolve,5));controller.abort(new Error('Cancelled price backoff'));
  await assert.rejects(pending,/Cancelled price backoff/);
  await new Promise(resolve=>setTimeout(resolve,10));assert.equal(calls,1);
});

test('429 recovery cannot accept a Pyth update whose signature is not finalized',async()=>{
  let calls=0;const read=createHeliusBonusPriceReader({rpcUrl,minIntervalMs:1,retryBaseMs:1,fetchImpl:async(_url,options)=>{
    calls++;return calls===1?rateLimited():response(JSON.parse(options.body).method,{finality:'confirmed'});
  }});
  await assert.rejects(read({asset:'SOL',beforeTime}),/finality or identity changed/);
});
