import test from 'node:test';
import assert from 'node:assert/strict';
import {createRotatingRpcTransport} from '../server/rpc-rotation.mjs';
import {SOLANA_GENESIS} from '../solana-network.js';
const reply=(p,result)=>({status:200,body:{jsonrpc:'2.0',id:p.id,result}});
test('rotating providers reject a wrong cluster before forwarding account reads',async()=>{
  const read=[];
  const transport=createRotatingRpcTransport({cluster:'devnet',free:[
    {name:'wrong',transport:async p=>{if(p.method==='getGenesisHash')return reply(p,SOLANA_GENESIS['mainnet-beta']);read.push('wrong');return reply(p,{context:{slot:100},value:1});}},
    {name:'right',transport:async p=>{if(p.method==='getGenesisHash')return reply(p,SOLANA_GENESIS.devnet);read.push('right');return reply(p,{context:{slot:100},value:1});}}]});
  const result=await transport({jsonrpc:'2.0',id:1,method:'getBalance',params:['wallet']});
  assert.equal(result.body.result.value,1);assert.deepEqual(read,['right']);
});
test('a fast provider returning lagging account state is skipped after a fresh head is observed',async()=>{
  const transport=createRotatingRpcTransport({cluster:'devnet',maxSlotLag:10,free:[
    {name:'fresh',transport:async p=>reply(p,p.method==='getGenesisHash'?SOLANA_GENESIS.devnet:{context:{slot:100},value:100})},
    {name:'lagging',transport:async p=>reply(p,p.method==='getGenesisHash'?SOLANA_GENESIS.devnet:{context:{slot:50},value:50})}]});
  const payload={jsonrpc:'2.0',id:1,method:'getBalance',params:['wallet',{commitment:'finalized'}]};
  await transport(payload);assert.equal((await transport(payload)).body.result.value,100);
  assert.equal(transport.stats().endpoints.find(row=>row.name==='lagging').staleResponses,1);
});
test('a confirmed blockhash context cannot mark a healthy finalized account read as stale',async()=>{
  const transport=createRotatingRpcTransport({cluster:'devnet',free:[{name:'healthy',transport:async p=>reply(p,p.method==='getGenesisHash'?SOLANA_GENESIS.devnet:{context:{slot:p.method==='getLatestBlockhash'?100:50},value:1})}]});
  await transport({jsonrpc:'2.0',id:1,method:'getLatestBlockhash',params:[{commitment:'confirmed'}]});
  const response=await transport({jsonrpc:'2.0',id:2,method:'getBalance',params:['wallet',{commitment:'finalized'}]});
  assert.equal(response.status,200);
});

const behind=p=>({status:200,body:{jsonrpc:'2.0',id:p.id,error:{code:-32016,message:'Minimum context slot has not been reached'}}});
test('an explicit minimum-slot rejection rotates a readonly repair without lowering its requested slot',async()=>{
  const reads=[];
  const endpoint=(name,read)=>({name,transport:async p=>p.method==='getGenesisHash'?reply(p,SOLANA_GENESIS['mainnet-beta']):(reads.push({name,params:p.params}),read(p))});
  const transport=createRotatingRpcTransport({cluster:'mainnet-beta',free:[endpoint('behind',behind)],paid:[endpoint('current',p=>reply(p,{context:{slot:103},value:[null]}))]});
  const payload={jsonrpc:'2.0',id:5,method:'getMultipleAccounts',params:[['account'],{commitment:'finalized',minContextSlot:100}]};
  const response=await transport(payload);
  assert.equal(response.body.result?.context.slot,103);
  assert.deepEqual(reads.map(row=>row.name),['behind','current']);
  assert.ok(reads.every(row=>row.params[1].minContextSlot===100));
  assert.equal(transport.stats().endpoints[0].staleResponses,1);
  assert.equal(transport.stats().endpoints[0].failures,1);
});

test('all minimum-slot rejections remain failures after bounded provider exhaustion',async()=>{
  const reads=[];
  const endpoint=name=>({name,transport:async p=>p.method==='getGenesisHash'?reply(p,SOLANA_GENESIS.devnet):(reads.push(name),behind(p))});
  const transport=createRotatingRpcTransport({cluster:'devnet',free:[endpoint('one'),endpoint('two')]});
  const response=await transport({jsonrpc:'2.0',id:6,method:'getMultipleAccounts',params:[['account'],{commitment:'finalized',minContextSlot:100}]});
  assert.equal(response.body.error.code,-32016);
  assert.deepEqual(reads,['one','two']);
  assert.ok(transport.stats().endpoints.every(row=>row.staleResponses===1));
});

test('minimum-slot rejections do not add transaction replay and unrelated read errors remain terminal',async()=>{
  for(const [method,code] of [['sendTransaction',-32016],['simulateTransaction',-32016],['getMultipleAccounts',-32602]]){
    const reads=[];
    const endpoint=name=>({name,transport:async p=>p.method==='getGenesisHash'?reply(p,SOLANA_GENESIS.devnet):(reads.push(name),{status:200,body:{jsonrpc:'2.0',id:p.id,error:{code,message:'Rejected'}}})});
    const transport=createRotatingRpcTransport({cluster:'devnet',free:[endpoint('one')],paid:[endpoint('two')]});
    const response=await transport({jsonrpc:'2.0',id:7,method,params:[]});
    assert.equal(response.body.error.code,code);
    assert.equal(reads.length,1,method+' must retain its existing terminal error behavior');
  }
});
