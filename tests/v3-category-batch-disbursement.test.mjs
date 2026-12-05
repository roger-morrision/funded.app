import test from 'node:test';
import assert from 'node:assert/strict';
import {createV3CategoryBatchRoutes} from '../server/routes/v3-category-batch-disbursement.mjs';

const MINT='So11111111111111111111111111111111111111112';
const run=async(env,input,over={})=>{
  const out={};
  const handler=createV3CategoryBatchRoutes({body:async()=>input,store:{read:async()=>({})},solanaCluster:'devnet',
    v3AuthorityKeypair:()=>{throw new Error('none');},requireAuthorized:()=>true,env,
    respond:(res,status,data)=>{out.status=status;out.data=data;},...over});
  const handled=await handler({method:'POST',headers:{}},{},new URL('http://x/api/keeper/disburse-v3-batch'));
  return {handled,...out};
};
const on={FUNDED_V3_AUTO_DISBURSEMENT_ENABLED:'true',FUNDED_V3_COMMUNITY_FUNDING_ENABLED:'true'};

test('other paths and methods are not handled', async () => {
  const handler=createV3CategoryBatchRoutes({respond:()=>{},env:{}});
  assert.equal(await handler({method:'GET'},{},new URL('http://x/api/keeper/disburse-v3-batch')),false);
  assert.equal(await handler({method:'POST'},{},new URL('http://x/api/keeper/disburse-v3')),false);
});

test('an unauthorized caller gets no response from the handler body', async () => {
  const r=await run(on,{},{requireAuthorized:()=>false});
  assert.equal(r.handled,true);assert.equal(r.status,undefined);
});

test('a category that is not activated is refused', async () => {
  assert.equal((await run({},{action:'community-funding',mint:MINT})).status,503);
  assert.equal((await run({FUNDED_V3_AUTO_DISBURSEMENT_ENABLED:'true'},{action:'community-funding',mint:MINT})).status,503);
  assert.equal((await run(on,{action:'creator-wallet-payout',mint:MINT})).status,503);
});

test('invalid mint or collection lists are rejected before any chain work', async () => {
  assert.equal((await run(on,{action:'community-funding',mint:'nope'})).status,400);
  assert.equal((await run(on,{action:'community-funding',mint:MINT,collectionSignatures:['bad']})).status,400);
  const many=Array.from({length:11},(_,i)=>String.fromCharCode(97+i).repeat(64));
  assert.equal((await run(on,{action:'community-funding',mint:MINT,collectionSignatures:many})).status,400);
});

test('a missing approved program is refused', async () => {
  const r=await run(on,{action:'community-funding',mint:MINT,collectionSignatures:['a'.repeat(64),'b'.repeat(64)]});
  assert.equal(r.status,503);
});
