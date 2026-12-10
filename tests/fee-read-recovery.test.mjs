import test from 'node:test';import assert from 'node:assert/strict';
import {collectFeeCandidates} from '../scripts/fee-collector-loop.mjs';
import {workerJsonResponse} from '../scripts/worker-json-response.mjs';
const unavailable=()=>Object.assign(Error('balance request failed'),{status:503});
async function scan(request){const failures=[];const result=await collectFeeCandidates({candidates:[{mint:'mint'}],pausedMints:new Set(),lifecycle:{assertRunning(){}},request,minimumLamports:()=>10n,onError:e=>failures.push(e),wait:async()=>{}});return{result,failures};}
test('collector recovers one temporary balance read failure without inventing fees or submitting a collection',async()=>{
 const calls=[];const r=await scan(async(path,body)=>{calls.push({path,body});if(calls.length===1)throw unavailable();return{overview:{available:true,pump:{status:'confirmed',accruedLamports:'0'}}};});
 assert.deepEqual(r.result,{collected:0,errors:0});assert.equal(calls.length,2);assert(calls.every(c=>c.body===undefined&&c.path.endsWith('?view=balance')));
});
test('collector bounds failed reads and never retries a failed financial submission',async()=>{
 let reads=0;const unavailableResult=await scan(async()=>{reads++;throw unavailable();});assert.equal(reads,2);assert.equal(unavailableResult.result.errors,1);
 let sends=0;reads=0;const sent=await scan(async(_path,body)=>{if(body){sends++;throw unavailable();}reads++;return{overview:{available:true,pump:{status:'confirmed',accruedLamports:'20'}}};});assert.equal(reads,1);assert.equal(sends,1);assert.equal(sent.result.errors,1);
});
test('permanent authorization failures remain unavailable without retry',async()=>{
 let reads=0;const r=await scan(async()=>{reads++;throw Object.assign(Error('Unauthorized'),{status:401});});assert.equal(reads,1);assert.equal(r.result.errors,1);
});
test('actual HTML proxy failures retain status for recovery while malformed success and submissions fail closed',async()=>{
 let calls=0;const r=await scan(async(path)=>workerJsonResponse(++calls===1?new Response('<h1>Unavailable</h1>',{status:503}):Response.json({overview:{available:true,pump:{status:'confirmed',accruedLamports:'0'}}}),path));assert.equal(calls,2);assert.equal(r.result.errors,0);
 await assert.rejects(workerJsonResponse(new Response('not JSON',{status:200}),'/read'),SyntaxError);
 let sends=0;const failed=await scan(async(path,body)=>body?(sends++,workerJsonResponse(new Response('',{status:503}),path)):{overview:{available:true,pump:{status:'confirmed',accruedLamports:'20'}}});assert.equal(sends,1);assert.equal(failed.result.errors,1);
});
