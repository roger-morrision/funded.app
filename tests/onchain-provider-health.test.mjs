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
