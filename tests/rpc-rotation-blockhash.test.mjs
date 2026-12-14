import test from 'node:test';
import assert from 'node:assert/strict';
import {createRotatingRpcTransport,PAID_FIRST_METHODS} from '../server/rpc-rotation.mjs';

test('a blockhash is read from the same provider tier that simulates and sends',async()=>{
  assert.ok(PAID_FIRST_METHODS.has('getLatestBlockhash')&&PAID_FIRST_METHODS.has('simulateTransaction'));
  const calls=[];
  const endpoint=name=>({name,transport:async payload=>{calls.push([name,payload.method]);return{status:200,headers:{},body:{jsonrpc:'2.0',id:1,result:{}}};},close(){}});
  const transport=createRotatingRpcTransport({free:[endpoint('free')],paid:[endpoint('paid')]});
  await transport({jsonrpc:'2.0',id:1,method:'getLatestBlockhash',params:[]});
  await transport({jsonrpc:'2.0',id:2,method:'simulateTransaction',params:[]});
  await transport({jsonrpc:'2.0',id:3,method:'getBalance',params:[]});
  assert.deepEqual(calls,[['paid','getLatestBlockhash'],['paid','simulateTransaction'],['free','getBalance']]);
});
