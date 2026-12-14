import test from 'node:test';
import assert from 'node:assert/strict';
import {createReserveReadScope} from '../server/reserve-read-scope.mjs';

test('reserve deadline aborts a supported transport and rejects late methods without starting another request',async()=>{
 let calls=0,observed,aborted=false;
 const scope=createReserveReadScope({url:'https://rpc.fixture.invalid',timeoutMs:15,
  makeConnection:(_url,options)=>({getAccountInfo:()=>options.fetch('https://rpc.fixture.invalid'),sendRawTransaction:()=>assert.fail('read scope sent bytes')}),
  transport:async(_target,{signal})=>{calls++;observed=signal;return new Promise((resolve,reject)=>{
   signal.addEventListener('abort',()=>{aborted=true;reject(signal.reason);},{once:true});
  });}});
 try{
  await assert.rejects(scope.connection.getAccountInfo(),{code:'RESERVE_READ_TIMEOUT'});
  assert.equal(observed.aborted,true);assert.equal(aborted,true);
  await assert.rejects(scope.connection.getAccountInfo(),{code:'RESERVE_READ_TIMEOUT'});assert.equal(calls,1);
  assert.throws(()=>scope.connection.sendRawTransaction(),/read-only/);
 }finally{scope.dispose();}
});

test('an uncancellable underlying read cannot resume a new RPC after scope disposal',async()=>{
 let calls=0,release;const held=new Promise(resolve=>{release=resolve;});
 const scope=createReserveReadScope({url:'https://rpc.fixture.invalid',timeoutMs:15,
  makeConnection:()=>({getAccountInfo:async()=>{calls++;await held;return{};},getBalance:async()=>{calls++;return 0;}})});
 try{
  const proof=(async()=>{await scope.connection.getAccountInfo();return scope.connection.getBalance();})();
  await assert.rejects(proof,{code:'RESERVE_READ_TIMEOUT'});release();await new Promise(resolve=>setImmediate(resolve));assert.equal(calls,1);
 }finally{release();scope.dispose();}
});
