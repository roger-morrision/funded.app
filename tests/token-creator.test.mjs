import test from 'node:test';
import assert from 'node:assert/strict';
import {createServer} from 'node:http';
import {once} from 'node:events';
import {PublicKey} from '@solana/web3.js';
import {PUMP_PROGRAM_ID,PUMP_SDK} from '@pump-fun/pump-sdk';
import {createTokenCreatorRoute} from '../server/routes/token-creator.mjs';

const mint=n=>new PublicKey(Buffer.from(Array.from({length:32},(_,i)=>(n+i)%256))).toBase58();
const route=(path,_method,pattern)=>pattern.exec(path)?.[1]||null;
const turn=()=>new Promise(resolve=>setTimeout(resolve,0));
function harness(options={}){
  const handle=createTokenCreatorRoute({route,solanaRpcUrl:'http://127.0.0.1:1',respond:(res,status,data)=>Object.assign(res,{status,data}),...options});
  return key=>{const res={};return{res,done:handle({method:'GET'},res,new URL(`http://local.test/api/tokens/${key}/creator`))};};
}
async function localRpc(t,reply){
  const server=createServer(reply);server.listen(0,'127.0.0.1');await once(server,'listening');
  t.after(async()=>{server.closeAllConnections();await new Promise(resolve=>server.close(resolve));});
  return `http://127.0.0.1:${server.address().port}`;
}
function rpcNull(req,res){let body='';req.on('data',chunk=>body+=chunk);req.on('end',()=>{res.writeHead(200,{'content-type':'application/json'});res.end(JSON.stringify({jsonrpc:'2.0',id:JSON.parse(body).id,result:{context:{slot:1},value:null}}));});}

test('creator lookup admits eight distinct pending mints while same-mint joins and cache hits stay available',async()=>{
  const pending=[];let calls=0;const read=harness({makeConnection:()=>({getAccountInfo:()=>{calls++;return new Promise((resolve,reject)=>pending.push({resolve,reject}));}})});
  const cached=read(mint(1));pending[0].resolve(null);await cached.done;await turn();
  const active=Array.from({length:8},(_,i)=>read(mint(i+10)));assert.equal(calls,9);
  const joined=read(mint(10)),hit=read(mint(1)),ninth=read(mint(30));await hit.done;
  // Resolve all work even on the old unbounded implementation so RED cannot hang.
  for(const job of pending.slice(1))job.resolve(null);
  await Promise.all([...active.map(row=>row.done),joined.done,ninth.done]);
  assert.equal(ninth.res.status,429);assert.equal(hit.res.status,200);assert.equal(joined.res.status,200);assert.equal(calls,9);
  await turn();const next=read(mint(31));pending.at(-1).reject(Error('local failure'));await next.done;assert.equal(next.res.status,502);
  await turn();const retry=read(mint(31));pending.at(-1).resolve(null);await retry.done;assert.equal(retry.res.status,200);
});

test('creator cache retains sixty-second negative retry and one-day known answers',async t=>{
  let clock=1000,calls=0,known=false;const creator=new PublicKey(mint(99));
  t.mock.method(PUMP_SDK,'decodeBondingCurve',()=>({creator}));
  const read=harness({now:()=>clock,makeConnection:()=>({getAccountInfo:async()=>{calls++;return known?{owner:PUMP_PROGRAM_ID}:null;}})});
  let request=read(mint(1));await request.done;await turn();clock+=59999;await read(mint(1)).done;assert.equal(calls,1);
  clock++;known=true;request=read(mint(1));await request.done;await turn();assert.equal(calls,2);assert.equal(request.res.data.creator,creator.toBase58());
  clock+=86399999;await read(mint(1)).done;assert.equal(calls,2);clock++;await read(mint(1)).done;assert.equal(calls,3);
});

test('default creator SDK transport disables rate-limit retries and requests a ten-second abort deadline',async t=>{
  let calls=0;const deadlines=[],originalTimeout=AbortSignal.timeout.bind(AbortSignal);
  t.mock.method(AbortSignal,'timeout',ms=>{deadlines.push(ms);return originalTimeout(ms);});
  const url=await localRpc(t,(req,res)=>{calls++;if(calls===1){req.resume();res.writeHead(429);res.end('rate limited');}else rpcNull(req,res);});
  const request=harness({solanaRpcUrl:url})(mint(1));await request.done;
  assert.equal(calls,1);assert.equal(request.res.status,502);assert.deepEqual(deadlines,[10000]);
});

test('default creator SDK transport aborts a pending local RPC when its deadline signal fires',async t=>{
  const deadline=new AbortController(),deadlines=[];
  t.mock.method(AbortSignal,'timeout',ms=>{deadlines.push(ms);return deadline.signal;});
  const url=await localRpc(t,(req,res)=>{if(deadlines.length){req.resume();deadline.abort(Error('controlled deadline'));}else rpcNull(req,res);});
  const request=harness({solanaRpcUrl:url})(mint(1));await request.done;
  assert.deepEqual(deadlines,[10000]);assert.equal(request.res.status,502);
});
